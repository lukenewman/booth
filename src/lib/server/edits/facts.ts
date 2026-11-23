import type { Database } from 'bun:sqlite';
import type { EditBody } from './types';

/**
 * Newest wins, per fact. The key names the one fact an edit changes; two edits
 * with the same key compete, and the one made later wins. Null: the edit has
 * no competing fact (a Discogs change, where Discogs itself is the truth).
 */
export function factKey(body: EditBody): string | null {
  switch (body.type) {
    case 'track.star': return `track:${body.trackId}:star`;
    case 'track.note': return `track:${body.trackId}:note`;
    case 'track.bpm': return `track:${body.trackId}:bpm`;
    case 'release.vet': return `release:${body.releaseId}:vet`;
    case 'release.tags': return `release:${body.releaseId}:tags`;
    // Trimmed, as the applier stores it, so ' Dub' and 'Dub' are one fact.
    case 'style.color': return `style:${body.style.trim()}:color`;
    case 'playlist.create':
    case 'playlist.delete': return `playlist:${body.playlistId}`;
    case 'playlist.rename': return `playlist:${body.playlistId}:name`;
    case 'playlist.target': return `playlist:${body.playlistId}:target`;
    case 'playlist.vinylOnly': return `playlist:${body.playlistId}:vinyl`;
    case 'playlist.rule': return `playlist:${body.playlistId}:rule`;
    case 'section.add':
    case 'section.delete': return `section:${body.sectionId}`;
    case 'section.rename': return `section:${body.sectionId}:name`;
    case 'section.order': return `playlist:${body.playlistId}:sections`;
    case 'entry.add':
    case 'entry.remove': return `entry:${body.entryId}`;
    case 'entry.move': return `entry:${body.entryId}:place`;
    case 'entry.order': return `playlist:${body.playlistId}:unsorted`;
    case 'crate.add':
    case 'crate.remove': return `crate:${body.playlistId}:${body.releaseId}`;
    case 'finding.settle': return `finding:${body.findingId}`;
    case 'playlist.folder': return `playlist:${body.playlistId}:folder`;
    case 'entry.addMissing': return `entry:${body.entryId}`;
    case 'folder.create':
    case 'folder.delete': return `folder:${body.folderId}`;
    case 'folder.rename': return `folder:${body.folderId}:name`;
    case 'folder.move': return `folder:${body.folderId}:parent`;
    case 'discogs.changed': return null;
  }
}

/**
 * Entry facts a removal would carry along with it: a crate removal takes the
 * record's tracks off the playlist, a section deletion moves its tracks to
 * Unsorted. A newer edit to any of them must not be undone by an older
 * removal arriving late.
 */
export function sweptFactKeys(db: Database, body: EditBody): string[] {
  let ids: { id: string }[] = [];
  if (body.type === 'crate.remove') {
    ids = db.prepare(
      `SELECT pt.id FROM playlist_track pt JOIN track t ON t.id = pt.track_id WHERE pt.playlist_id = ? AND t.release_id = ?`,
    ).all(body.playlistId, body.releaseId) as { id: string }[];
  } else if (body.type === 'section.delete') {
    ids = db.prepare(`SELECT id FROM playlist_track WHERE playlist_id = ? AND section_id = ?`).all(body.playlistId, body.sectionId) as { id: string }[];
  }
  return ids.flatMap(({ id }) => [`entry:${id}`, `entry:${id}:place`]);
}

export interface FactStamp {
  at: string;
  origin: string;
}

export function factStamp(db: Database, key: string): FactStamp | null {
  return (db.prepare(`SELECT at, origin FROM edit_fact WHERE fact_key = ?`).get(key) as FactStamp | null) ?? null;
}

/**
 * Later wins. An equal time is broken by comparing origins as strings, so
 * every device breaks the tie the same way. The same stamp is not newer than
 * itself, which is what makes a repeated edit change nothing.
 */
export function isNewer(incoming: FactStamp, stored: FactStamp | null): boolean {
  if (!stored) return true;
  if (incoming.at !== stored.at) return incoming.at > stored.at;
  return incoming.origin > stored.origin;
}

/** Record that a fact changed. Keeps the newer of the stored and given stamps. */
export function recordFact(db: Database, key: string, stamp: FactStamp): void {
  if (!isNewer(stamp, factStamp(db, key))) return;
  db.prepare(
    `INSERT INTO edit_fact (fact_key, at, origin) VALUES (?, ?, ?)
       ON CONFLICT(fact_key) DO UPDATE SET at = excluded.at, origin = excluded.origin`,
  ).run(key, stamp.at, stamp.origin);
}
