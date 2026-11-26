/**
 * Spike: write a booth playlist to a folder laid out like a rekordbox USB
 * export — audio under /Contents, the DeviceSQL database, and per-track
 * analysis copied from rekordbox's local store with its path rewritten.
 *
 *   bun scripts/spike-cdj-usb.ts --playlist "STEREO OCTOBER" --out /path/to/usb-root [--grids booth]
 *
 * With --grids booth, beat grids and BPM come from booth's own tracker
 * (analysis/beats.ts) instead of rekordbox's; waveforms are still rekordbox's.
 *
 * With --analysis booth, every analysis file is built by booth from scratch
 * (grid, waveforms, MP3 seek index), so tracks rekordbox never saw go on too.
 *
 * Reads the booth database read-only. Tracks without a local file, or that
 * rekordbox has not analysed, are skipped and listed.
 */
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { artworkPath, thumbnailsFor } from '../src/lib/server/cdj/artwork';
import { readCues, withCues, type Cue } from '../src/lib/server/cdj/cues';
import { mp3Frames, seekHint } from '../src/lib/server/cdj/mp3';
import { readRekordboxCues } from '../src/lib/server/cdj/rekordbox-xml';
import { AnlzSlots, anlzFolder, indexLocalAnalysis, withBeatGrid, withPath, type LocalAnalysis } from '../src/lib/server/cdj/anlz';
import { BEAT_RATE, logMelSpectrogram, onnxBeatModel, pickBeats, trackLogits, type BeatModel } from '../src/lib/server/analysis/beats';
import { decodeWhole } from '../src/lib/server/analysis/decode';
import { waveforms } from '../src/lib/server/analysis/waveform';
import { buildAnalysisFiles } from '../src/lib/server/cdj/anlzBuild';
import { vbrIndex } from '../src/lib/server/cdj/vbr';
import { fitGrid, gridBeats, rekordboxShiftMs, type GridBeat } from '../src/lib/server/analysis/grid';
import {
	EXPORT_EXT_TABLES,
	FileType,
	STATIC_ROWS,
	Table,
	albumRow,
	artistRow,
	artworkRow,
	buildDatabase,
	hex,
	namedRow,
	playlistEntryRow,
	playlistTreeRow,
	rawRow,
	trackRow,
	type RowBuilder,
	type TrackRow
} from '../src/lib/server/cdj/pdb';

function arg(name: string): string | undefined {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : undefined;
}
const playlistName = arg('playlist');
const outRoot = arg('out');
// Optional: rekordbox's collection XML export, for hot and memory cues.
const xmlPath = arg('rekordbox-xml');
// Optional: a USBANLZ-shaped folder (say, a rekordbox stick) to take cues from, found by path hash.
const cuesAnlzRoot = arg('cues-from-anlz');
// 'booth' to write booth's own beat grids instead of rekordbox's.
const grids = arg('grids') ?? 'rekordbox';
// 'booth' to build every analysis file from scratch instead of copying rekordbox's.
const analysisMode = arg('analysis') ?? 'rekordbox';
let beatModel: BeatModel | null = null;
/** Booth's grid for a file, on rekordbox's time base. */
async function boothGrid(path: string, durationMs: number): Promise<GridBeat[] | null> {
	beatModel ??= await onnxBeatModel(join(homedir(), '.booth/models/beat_this-final0.onnx'));
	const { beats, downbeats } = pickBeats(await trackLogits(logMelSpectrogram(await decodeWhole(path, BEAT_RATE)), beatModel));
	const grid = fitGrid(beats.map((b) => b * 1000));
	return grid ? gridBeats(grid, downbeats.map((d) => d * 1000), durationMs, rekordboxShiftMs(path)) : null;
}
/** Everything booth makes for a file, from one decode. */
async function boothAnalysis(path: string, durationMs: number) {
	beatModel ??= await onnxBeatModel(join(homedir(), '.booth/models/beat_this-final0.onnx'));
	const samples = await decodeWhole(path, BEAT_RATE);
	const { beats, downbeats } = pickBeats(await trackLogits(logMelSpectrogram(samples), beatModel));
	const grid = fitGrid(beats.map((b) => b * 1000));
	return {
		beats: grid ? gridBeats(grid, downbeats.map((d) => d * 1000), durationMs, rekordboxShiftMs(path)) : [],
		waveforms: waveforms(samples, BEAT_RATE),
		vbr: vbrIndex(path),
	};
}
if (!playlistName || !outRoot) {
	console.error('usage: bun scripts/spike-cdj-usb.ts --playlist NAME --out DIR');
	process.exit(1);
}

const db = new Database(process.env.BOOTH_DB_PATH ?? join(homedir(), '.booth/booth.db'), { readonly: true });
const rows = db
	.query(
		`SELECT pt.position, t.id, t.title, a.name AS artist, t.album, t.duration_ms, r.year,
		        mk.key_value AS path
		   FROM playlist p
		   JOIN playlist_track pt ON pt.playlist_id = p.id
		   JOIN track t ON t.id = pt.track_id
		   JOIN artist a ON a.id = t.artist_id
		   LEFT JOIN release r ON r.id = t.release_id
		   LEFT JOIN match_key mk ON mk.entity_kind = 'track' AND mk.entity_id = t.id AND mk.key_type = 'file_path'
		  WHERE p.name = ?
		  ORDER BY pt.position`
	)
	.all(playlistName) as {
	position: number;
	id: string;
	title: string;
	artist: string;
	album: string | null;
	duration_ms: number | null;
	year: number | null;
	path: string | null;
}[];
if (!rows.length) throw new Error(`no playlist named ${playlistName}`);

const facetQuery = db.query(
	`SELECT key, value FROM source_facets WHERE entity_kind = 'track' AND source = 'local' AND entity_id = ?`
);
function facets(trackId: string): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const f of facetQuery.all(trackId) as { key: string; value: string }[]) {
		try {
			out[f.key] = JSON.parse(f.value);
		} catch {
			out[f.key] = f.value;
		}
	}
	return out;
}

const cuesByPath = xmlPath ? readRekordboxCues(xmlPath) : new Map();
if (xmlPath) console.log(`read cues for ${cuesByPath.size} tracks from the rekordbox XML`);
console.log('indexing rekordbox analysis…');
const analysis = indexLocalAnalysis();

/** Picks rekordbox's analysis for a file: same name, and a beat grid that ends inside the track. */
function findAnalysis(path: string, durationMs: number | null): LocalAnalysis | null {
	const candidates = analysis.get(basename(path).normalize('NFC')) ?? [];
	const fits = candidates.filter((c) => {
		const last = c.grid?.beats.at(-1)?.timeMs;
		return last !== undefined && (durationMs == null || (last <= durationMs && last > durationMs - 20_000));
	});
	return fits.length === 1 ? fits[0] : null;
}

const fat = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '').slice(0, 120) || '_';
const today = new Date().toISOString().slice(0, 10);

const artists = new Map<string, number>();
const albums = new Map<string, number>();
const genres = new Map<string, number>();
// One artwork row per distinct picture, keyed by its thumbnail's hash.
const artwork = new Map<string, number>();
const idFor = (m: Map<string, number>, k: string) => {
	if (!m.has(k)) m.set(k, m.size + 1);
	return m.get(k)!;
};

const tracks: TrackRow[] = [];
const anlzSlots = new AnlzSlots();
const skipped: string[] = [];
for (const r of rows) {
	const label = `${r.artist} — ${r.title}`;
	if (!r.path || !existsSync(r.path)) {
		skipped.push(`${label}: no local file`);
		continue;
	}
	const found = analysisMode === 'booth' ? null : findAnalysis(r.path, r.duration_ms);
	if (!found && analysisMode !== 'booth') {
		skipped.push(`${label}: no unambiguous rekordbox analysis`);
		continue;
	}
	const ext = extname(r.path).toLowerCase().slice(1);
	const fileType = (FileType as Record<string, number>)[ext === 'aif' ? 'aiff' : ext];
	if (!fileType) {
		skipped.push(`${label}: unsupported file type ${ext}`);
		continue;
	}
	const built = analysisMode === 'booth' ? await boothAnalysis(r.path, r.duration_ms ?? 0) : null;
	const rbBeats = found?.grid!.beats ?? [];
	const beats = built ? built.beats : grids === 'booth' ? await boothGrid(r.path, r.duration_ms ?? rbBeats.at(-1)!.timeMs + 1000) : rbBeats;
	if (!beats?.length && !built) {
		skipped.push(`${label}: booth found no steady beat`);
		continue;
	}
	let vsRekordbox = '';
	if (grids === 'booth' && found) {
		// How booth's grid sits against rekordbox's, for reading the result on the player.
		const period = 6_000_000 / rbBeats[0].tempoCenti;
		const mid = beats[Math.floor(beats.length / 2)];
		const nearestRb = rbBeats.reduce((a, b) => (Math.abs(b.timeMs - mid.timeMs) < Math.abs(a.timeMs - mid.timeMs) ? b : a));
		const off = mid.timeMs - nearestRb.timeMs;
		vsRekordbox = `\n      booth ${(beats[0].tempoCenti / 100).toFixed(2)} BPM vs rekordbox ${(rbBeats[0].tempoCenti / 100).toFixed(2)}; mid-track booth is ${off >= 0 ? '+' : ''}${off} ms (${(off / period).toFixed(2)} beat) from rekordbox; bar 1 ${mid.beatInBar === nearestRb.beatInBar ? 'agrees' : 'differs'}`;
	}
	const f = facets(r.id);
	const id = tracks.length + 1;
	const usbPath = `/Contents/${fat(r.artist)}/${fat(r.album ?? 'Unknown Album')}/${fat(basename(r.path))}`;
	// Players find analysis by hashing the audio path, not via the database row.
	const { folder: anlzDir, stem } = anlzSlots.assign(usbPath);

	// Audio
	mkdirSync(dirname(join(outRoot, usbPath)), { recursive: true });
	copyFileSync(r.path, join(outRoot, usbPath));
	// Analysis, with PPTH naming the file's place on the stick
	mkdirSync(join(outRoot, anlzDir), { recursive: true });
	// and cues from the rekordbox XML, which the local copies leave empty
	let cues: Cue[] = cuesByPath.get(r.path.normalize('NFC')) ?? [];
	if (!cues.length && cuesAnlzRoot) {
		const ext = join(cuesAnlzRoot, anlzFolder(usbPath).replace('/PIONEER/USBANLZ/', ''), 'ANLZ0000.EXT');
		if (existsSync(ext)) cues = readCues(readFileSync(ext));
	}
	const frames = cues.length ? mp3Frames(r.path) : null;
	const seek = frames ? (t: number) => seekHint(frames, t) : undefined;
	const bpm = beats.length ? beats[0].tempoCenti / 100 : 0;
	if (built) {
		let { dat, ext } = buildAnalysisFiles({ usbPath, beats, waveforms: built.waveforms, vbr: built.vbr });
		if (cues.length) {
			dat = withCues(dat, 'DAT', cues, bpm, seek);
			ext = withCues(ext, 'EXT', cues, bpm, seek);
		}
		writeFileSync(join(outRoot, anlzDir, `${stem}.DAT`), dat);
		writeFileSync(join(outRoot, anlzDir, `${stem}.EXT`), ext);
	}
	for (const ext of found ? (['DAT', 'EXT', '2EX'] as const) : []) {
		const src = join(found!.dir, `ANLZ0000.${ext}`);
		if (!existsSync(src)) continue;
		let bytes = withPath(readFileSync(src), usbPath);
		if (grids === 'booth' && ext !== '2EX') bytes = withBeatGrid(bytes, beats);
		if (cues.length && ext !== '2EX') bytes = withCues(bytes, ext, cues, bpm, seek);
		writeFileSync(join(outRoot, anlzDir, `${stem}.${ext}`), bytes);
	}

	// Album art, from the picture embedded in the file
	let artworkId = 0;
	const thumbs = thumbnailsFor(r.path);
	if (thumbs) {
		const key = createHash('sha1').update(thumbs.small).digest('hex');
		artworkId = artwork.get(key) ?? 0;
		if (!artworkId) {
			artworkId = idFor(artwork, key);
			for (const [medium, bytes] of [[false, thumbs.small], [true, thumbs.medium]] as const) {
				const at = join(outRoot, artworkPath(artworkId, medium));
				mkdirSync(dirname(at), { recursive: true });
				writeFileSync(at, bytes);
			}
		}
	}

	const artistId = idFor(artists, r.artist);
	tracks.push({
		id,
		title: r.title,
		artistId,
		albumId: r.album ? idFor(albums, `${artistId}\u0000${r.album}`) : 0,
		genreId: typeof f.genre === 'string' && f.genre ? idFor(genres, f.genre) : 0,
		labelId: 0,
		keyId: 0,
		artworkId,
		sampleRate: Number(f.sampleRate) || 44100,
		sampleDepth: 16,
		bitrate: Number(f.bitRate) || 0,
		fileSize: statSync(r.path).size,
		fileType,
		durationSec: Math.round((r.duration_ms ?? 0) / 1000),
		tempoCenti: beats[0]?.tempoCenti ?? 0,
		trackNumber: 0,
		discNumber: 0,
		year: r.year ?? 0,
		rating: 0,
		colorId: 0,
		dateAdded: today,
		analyzePath: `${anlzDir}/${stem}.DAT`,
		analyzeDate: today,
		comment: '',
		mixName: '',
		releaseDate: '',
		filename: basename(usbPath),
		filePath: usbPath
	});
	console.log(`  ✓ ${label}  (${bpm.toFixed(2)} BPM, ${beats.length} beats${cues.length ? `, ${cues.filter((c) => c.num >= 0).length} hot / ${cues.filter((c) => c.num < 0).length} memory cues` : ''})${vsRekordbox}`);
}

const albumArtist = new Map([...albums.keys()].map((k) => [k, Number(k.split('\u0000')[0])]));
const tableRows: Partial<Record<number, RowBuilder[]>> = {
	[Table.tracks]: tracks.map(trackRow),
	[Table.genres]: [...genres].map(([name, id]) => namedRow(id, name)),
	[Table.artists]: [...artists].map(([name, id]) => artistRow(id, name)),
	[Table.albums]: [...albums].map(([k, id]) => albumRow(id, albumArtist.get(k)!, k.split('\u0000')[1])),
	[Table.artwork]: [...artwork.values()].map((id) => artworkRow(id, artworkPath(id, false))),
	[Table.playlistTree]: [playlistTreeRow({ id: 1, parentId: 0, sortOrder: 0, isFolder: false, name: playlistName })],
	[Table.playlistEntries]: tracks.map((t, k) => playlistEntryRow(k + 1, t.id, 1))
};
for (const [type, hexRows] of Object.entries(STATIC_ROWS)) tableRows[Number(type)] = hexRows!.map((h) => rawRow(hex(h)));

const exportPdb = buildDatabase(
	Object.values(Table).map((type) => ({ type, rows: tableRows[type] ?? [] }))
);
const exportExtPdb = buildDatabase(EXPORT_EXT_TABLES.map((t) => ({ type: t.type, rows: t.rows.map((h) => rawRow(hex(h))) })));
mkdirSync(join(outRoot, 'PIONEER/rekordbox'), { recursive: true });
writeFileSync(join(outRoot, 'PIONEER/rekordbox/export.pdb'), exportPdb);
writeFileSync(join(outRoot, 'PIONEER/rekordbox/exportExt.pdb'), exportExtPdb);

console.log(`\nwrote ${tracks.length} tracks, ${artists.size} artists, ${albums.size} albums, ${artwork.size} artworks to ${outRoot}`);
if (skipped.length) console.log(`skipped ${skipped.length}:\n  ${skipped.join('\n  ')}`);
// onnxruntime crashes Bun on a normal exit.
process.exit(0);
