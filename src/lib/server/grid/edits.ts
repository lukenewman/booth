/**
 * Grid edits per audio file, and which file a track plays. Pure SQL so the
 * BPM resolver (cloud-safe) can use it. How an edit is found for a file (by id,
 * else by audio fingerprint, ignored when the audio changed) lives in perAudio.ts.
 */
import type { Database } from 'bun:sqlite';
import type { GridEditKind, GridSpec } from '$lib/deck/types';
import { clearByAudio, rowsByAudio, saveByAudio } from './perAudio';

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

export function gridEditsFor(db: Database, files: Pick<PlayingFile, 'id' | 'fingerprint'>[]): Map<string, StoredGridEdit> {
	const out = new Map<string, StoredGridEdit>();
	for (const [id, r] of rowsByAudio<Row>(db, 'grid_edit', files)) out.set(id, toEdit(r));
	return out;
}

export const gridEditFor = (db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>) => gridEditsFor(db, [file]).get(file.id) ?? null;

/** One edit per piece of audio: saving drops other files' edits for the same fingerprint, so an older one can't win back (say, when a takeover is undone). */
export function saveGridEdit(db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>, spec: GridSpec, kind: GridEditKind, base: StoredGridEdit['base']): void {
	saveByAudio(db, 'grid_edit', file, { tempo_centi: spec.tempoCenti, first_beat_ms: spec.firstBeatMs, first_beat_in_bar: spec.firstBeatInBar, kind, base });
}

export function clearGridEdit(db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>): void {
	clearByAudio(db, 'grid_edit', file);
}

/** The tracks that play this file (linked, or pointed at it by their file_path key): the ones whose managed copies get rewritten after an edit. */
export function tracksPlaying(db: Database, fileId: string): string[] {
	return (db
		.prepare(
			`SELECT entity_id AS id FROM source_link WHERE entity_kind = 'track' AND source = 'local' AND external_id = ?
			 UNION SELECT mk.entity_id FROM match_key mk JOIN audio_file f ON f.path = mk.key_value
			  WHERE mk.entity_kind = 'track' AND mk.key_type = 'file_path' AND f.id = ?`,
		)
		.all(fileId, fileId) as { id: string }[]).map((r) => r.id);
}
