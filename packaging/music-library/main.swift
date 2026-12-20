// Booth's reader for the Music app's library (BOO-259).
//
//   booth-music-library <out.xml>
//
// Reads the library through Apple's iTunesLibrary framework, the one DJ apps
// use, and writes it as a plist shaped like Music's own "Library.xml" export,
// so Booth's import reads it the same way. The Music app needn't be open, and
// isn't opened. Newer Music apps no longer offer to share that export, and a
// hand-made one never updates, so this is how Booth keeps up with the library.
//
// Writes to a temporary file and renames it over <out.xml>, so a reader never
// sees half a file. Prints {"tracks":N,"playlists":N} when done (tracks with
// a file, the ones Booth imports), and {"progress":n,"total":N} lines while it
// reads. Stops by itself when Booth quits. On failure,
// prints the reason to stderr and exits 2 (the library can't be read) or 1.
import Foundation
import iTunesLibrary

func fail(_ message: String, _ code: Int32) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(code)
}

guard CommandLine.arguments.count == 2 else { fail("usage: booth-music-library <out.xml>", 1) }
let outPath = CommandLine.arguments[1]

// Nobody is left to use the copy once Booth has quit, and a second read started by the next launch would compete with this one.
let parent = getppid()
Thread.detachNewThread {
  while true {
    if getppid() != parent { exit(1) }
    Thread.sleep(forTimeInterval: 1)
  }
}

var reported = Date.distantPast
func report(_ done: Int, _ total: Int) {
  guard Date().timeIntervalSince(reported) > 0.5 else { return }
  reported = Date()
  FileHandle.standardOutput.write("{\"progress\":\(done),\"total\":\(total)}\n".data(using: .utf8)!)
}

let library: ITLibrary
do {
  library = try ITLibrary(apiVersion: "1.0")
} catch {
  fail("can't read the Music library: \(error.localizedDescription)", 2)
}

// The export spells persistent ids as 16 upper-case hex digits; Booth keys
// tracks and playlists on them, so they must match exactly.
func hex(_ id: NSNumber) -> String { String(format: "%016llX", id.uint64Value) }

// The export turns a NUL in a field into a space (some Bandcamp comments end in
// one); a NUL would also make the plist unreadable.
func clean(_ s: String) -> String { s.replacingOccurrences(of: "\u{0}", with: " ") }

// Encoded by hand: a file URL built by Foundation decomposes the name again.
func fileURL(_ url: URL) -> String {
  let path = url.path.precomposedStringWithCanonicalMapping
  return "file://" + (path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? path)
}

let items = library.allMediaItems
var trackIds: [NSNumber: Int] = [:]
var tracks: [String: Any] = [:]
for (index, item) in items.enumerated() {
  let id = index + 1
  report(index, items.count)
  trackIds[item.persistentID] = id
  var t: [String: Any] = ["Track ID": id, "Persistent ID": hex(item.persistentID), "Name": clean(item.title)]
  if let v = item.artist?.name, !v.isEmpty { t["Artist"] = clean(v) }
  if let v = item.album.albumArtist, !v.isEmpty { t["Album Artist"] = clean(v) }
  if let v = item.album.title, !v.isEmpty { t["Album"] = clean(v) }
  if item.album.isCompilation { t["Compilation"] = true }
  if !item.genre.isEmpty { t["Genre"] = clean(item.genre) }
  if let v = item.kind, !v.isEmpty { t["Kind"] = clean(v) }
  if let v = item.comments, !v.isEmpty { t["Comments"] = clean(v) }
  if item.year > 0 { t["Year"] = item.year }
  if item.totalTime > 0 { t["Total Time"] = item.totalTime }
  // With the length, how Booth tells that two entries are one song (BOO-264).
  if item.fileSize > 0 { t["Size"] = item.fileSize }
  if item.trackNumber > 0 { t["Track Number"] = item.trackNumber }
  if item.beatsPerMinute > 0 { t["BPM"] = item.beatsPerMinute }
  // A computed rating is the album's, not a star on this track; the export
  // leaves it out too.
  if item.rating > 0 && !item.isRatingComputed { t["Rating"] = item.rating }
  if item.playCount > 0 { t["Play Count"] = item.playCount }
  if item.bitrate > 0 { t["Bit Rate"] = item.bitrate }
  if item.sampleRate > 0 { t["Sample Rate"] = item.sampleRate }
  if let v = item.addedDate { t["Date Added"] = v }
  // Dates added are the true times. The export shifts summer dates by an hour
  // (it applies the offset in force when it was written), so a library first
  // read from an export moves those by up to an hour, once.
  // Paths composed (NFC), as the export writes them: Booth matches files by
  // path, and the framework hands back some names decomposed.
  if let v = item.location { t["Location"] = fileURL(v) }
  tracks[String(id)] = t
}

var playlists: [[String: Any]] = []
for p in library.allPlaylists {
  var d: [String: Any] = ["Name": p.name, "Playlist Persistent ID": hex(p.persistentID)]
  if let parent = p.parentID { d["Parent Persistent ID"] = hex(parent) }
  if p.isMaster { d["Master"] = true }
  if p.distinguishedKind != .kindNone { d["Distinguished Kind"] = p.distinguishedKind.rawValue }
  switch p.kind {
  case .folder: d["Folder"] = true
  // The export carries the rules here; Booth only asks whether the key is there.
  case .smart, .genius: d["Smart Info"] = Data()
  default: break
  }
  if p.kind != .folder {
    d["Playlist Items"] = p.items.compactMap { trackIds[$0.persistentID] }.map { ["Track ID": $0] }
  }
  playlists.append(d)
}

let root: [String: Any] = [
  "Major Version": 1,
  "Minor Version": 1,
  "Date": Date(),
  "Application Version": library.applicationVersion,
  "Tracks": tracks,
  "Playlists": playlists,
]

do {
  let data = try PropertyListSerialization.data(fromPropertyList: root, format: .xml, options: 0)
  let out = URL(fileURLWithPath: outPath)
  let temp = out.deletingLastPathComponent().appendingPathComponent(".\(out.lastPathComponent).\(getpid()).tmp")
  try data.write(to: temp)
  if rename(temp.path, out.path) != 0 {
    try? FileManager.default.removeItem(at: temp)
    fail("can't write \(outPath): \(String(cString: strerror(errno)))", 1)
  }
} catch {
  fail("can't write \(outPath): \(error.localizedDescription)", 1)
}
// Tracks with a file: the ones Booth imports.
let withFiles = tracks.values.filter { ($0 as! [String: Any])["Location"] != nil }.count
print("{\"tracks\":\(withFiles),\"playlists\":\(playlists.count)}")
