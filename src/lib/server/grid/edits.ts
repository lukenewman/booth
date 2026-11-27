/**
 * Grid edits per audio file, and which file a track plays. Pure SQL so the
 * BPM resolver (cloud-safe) can use it. An edit is found by its file's id; failing
 * that, by the audio fingerprint, so a copy Booth made of the file (same audio)
 * carries it. An edit whose fingerprint differs from the file's is ignored: the
 * audio changed and its times would point at the wrong music.
 */
import type { Database } from 'bun:sqlite';
import type { GridEditKind, GridSpec } from '$lib/deck/types';

export interface PlayingFile { id: string; path: string; present: number; fingerprint: string | null }
export interface StoredGridEdit extends GridSpec { kind: GridEditKind; base: 'booth' | 'rekordbox' | 'none'; editedAt: string }

interface Row { file_id: string; fingerprint: string | null; tempo_centi: number; first_beat_ms: number; first_beat_in_bar: number; kind: GridEditKind; base: StoredGridEdit['base']; edited_at: string }
const toEdit = (r: Row): StoredGridEdit => ({ tempoCenti: r.tempo_centi, firstBeatMs: r.first_beat_ms, firstBeatInBar: r.first_beat_in_bar, kind: r.kind, base: r.base, editedAt: r.edited_at });
const COLS = `f.id, f.path, f.present, f.fingerprint`;
const marks = (n: number) => Array(n).fill('?').join(',');

/** The chosen file, else the file at the path playback streams (a takeover points it at the managed copy), else the linked local file. */
export function playingFile(db: Database, trackId: string, fileId?: string): PlayingFile | null {
	if (fileId) return db.prepare(`SELECT ${COLS} FROM audio_file f WHERE f.id = ?`).get(fileId) as PlayingFile | null;
	return playingFiles(db, [trackId]).get(trackId) ?? null;
}

export function playingFiles(db: Database, trackIds: string[]): Map<string, PlayingFile> {
	const out = new Map<string, PlayingFile>();
	if (!trackIds.length) return out;
	const streamed = db
		.prepare(
			`SELECT mk.entity_id AS track_id, ${COLS} FROM match_key mk JOIN audio_file f ON f.path = mk.key_value
			  WHERE mk.entity_kind = 'track' AND mk.key_type = 'file_path' AND mk.entity_id IN (${marks(trackIds.length)})`,
		)
		.all(...trackIds) as (PlayingFile & { track_id: string })[];
	for (const { track_id, ...f } of streamed) out.set(track_id, f);
	const rest = trackIds.filter((t) => !out.has(t));
	if (!rest.length) return out;
	const linked = db
		.prepare(
			`SELECT sl.entity_id AS track_id, ${COLS} FROM source_link sl JOIN audio_file f ON f.id = sl.external_id
			  WHERE sl.entity_kind = 'track' AND sl.source = 'local' AND sl.entity_id IN (${marks(rest.length)})
			  ORDER BY f.present ASC`, // present last, so it wins the set below
		)
		.all(...rest) as (PlayingFile & { track_id: string })[];
	for (const { track_id, ...f } of linked) out.set(track_id, f);
	return out;
}

export function fileBelongsTo(db: Database, trackId: string, fileId: string): boolean {
	return !!db
		.prepare(
			`SELECT 1 FROM source_link WHERE entity_kind = 'track' AND source = 'local' AND entity_id = ? AND external_id = ?
			 UNION SELECT 1 FROM match_key mk JOIN audio_file f ON f.path = mk.key_value
			  WHERE mk.entity_kind = 'track' AND mk.key_type = 'file_path' AND mk.entity_id = ? AND f.id = ?`,
		)
		.get(trackId, fileId, trackId, fileId);
}

const sameAudio = (edit: string | null, file: string | null) => edit == null || file == null || edit === file;

export function gridEditsFor(db: Database, files: Pick<PlayingFile, 'id' | 'fingerprint'>[]): Map<string, StoredGridEdit> {
	const out = new Map<string, StoredGridEdit>();
	if (!files.length) return out;
	try {
		const direct = db.prepare(`SELECT * FROM grid_edit WHERE file_id IN (${marks(files.length)})`).all(...files.map((f) => f.id)) as Row[];
		const byId = new Map(direct.map((r) => [r.file_id, r]));
		const fps = [...new Set(files.map((f) => f.fingerprint).filter((x): x is string => !!x))];
		const byFp = new Map<string, Row>();
		if (fps.length) {
			const rows = db.prepare(`SELECT * FROM grid_edit WHERE fingerprint IN (${marks(fps.length)}) ORDER BY edited_at`).all(...fps) as Row[];
			for (const r of rows) byFp.set(r.fingerprint!, r); // newest wins
		}
		for (const f of files) {
			const d = byId.get(f.id);
			if (d && sameAudio(d.fingerprint, f.fingerprint)) out.set(f.id, toEdit(d));
			else if (f.fingerprint && byFp.has(f.fingerprint)) out.set(f.id, toEdit(byFp.get(f.fingerprint)!));
		}
	} catch {
		// A Booth Cloud snapshot from an older desktop has no grid_edit table.
	}
	return out;
}

export const gridEditFor = (db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>) => gridEditsFor(db, [file]).get(file.id) ?? null;

/** One edit per piece of audio: saving drops other files' edits for the same fingerprint, so an older one can't win back (say, when a takeover is undone). */
export function saveGridEdit(db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>, spec: GridSpec, kind: GridEditKind, base: StoredGridEdit['base']): void {
	if (file.fingerprint) db.prepare(`DELETE FROM grid_edit WHERE fingerprint = ? AND file_id != ?`).run(file.fingerprint, file.id);
	db.prepare(
		`INSERT INTO grid_edit (file_id, fingerprint, tempo_centi, first_beat_ms, first_beat_in_bar, kind, base, edited_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
		 ON CONFLICT (file_id) DO UPDATE SET fingerprint = excluded.fingerprint, tempo_centi = excluded.tempo_centi,
		   first_beat_ms = excluded.first_beat_ms, first_beat_in_bar = excluded.first_beat_in_bar,
		   kind = excluded.kind, base = excluded.base, edited_at = excluded.edited_at`,
	).run(file.id, file.fingerprint, spec.tempoCenti, spec.firstBeatMs, spec.firstBeatInBar, kind, base);
}

/** Removes the file's edit and any edit it would find by fingerprint, so a cleared edit can't come back through another copy. */
export function clearGridEdit(db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>): void {
	db.prepare(`DELETE FROM grid_edit WHERE file_id = ? OR (? IS NOT NULL AND fingerprint = ?)`).run(file.id, file.fingerprint, file.fingerprint);
}
