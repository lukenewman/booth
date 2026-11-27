/**
 * What the deck draws for a track: which audio file plays, its grid (Booth's or
 * rekordbox's, by the analysis setting, as the shown BPM is chosen) and its cues,
 * all moved onto the audio element's time base. Booth's grid and rekordbox's grid
 * and cues are kept on rekordbox's time base, which runs `shiftMs` later than a
 * browser's (rekordbox keeps the encoder delay browsers drop).
 */
import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { loadAnalysis } from '../analysis/store';
import { beatsFromStored, rekordboxShiftMs } from '../analysis/grid';
import { bpmSource } from '../library/bpm';
import type { DeckCue, DeckGrid, DeckTrack } from '$lib/deck/types';
import type { Cue } from '../cdj/cues';
import type { GridSection } from '../cdj/rekordbox-xml';

interface FileRow { id: string; path: string; present: number }

/**
 * The file a track plays: the chosen one, else the file at the path playback
 * streams (its file_path match key, which a takeover points at the managed copy),
 * else its linked local file.
 */
function fileFor(db: Database, trackId: string, fileId?: string): FileRow | null {
	if (fileId) return db.prepare(`SELECT id, path, present FROM audio_file WHERE id = ?`).get(fileId) as FileRow | null;
	const streamed = db
		.prepare(
			`SELECT f.id, f.path, f.present FROM match_key mk JOIN audio_file f ON f.path = mk.key_value
			  WHERE mk.entity_kind = 'track' AND mk.entity_id = ? AND mk.key_type = 'file_path'`,
		)
		.get(trackId) as FileRow | null;
	if (streamed) return streamed;
	return db
		.prepare(
			`SELECT f.id, f.path, f.present FROM source_link sl JOIN audio_file f ON f.id = sl.external_id
			  WHERE sl.entity_kind = 'track' AND sl.source = 'local' AND sl.entity_id = ?
			  ORDER BY f.present DESC LIMIT 1`,
		)
		.get(trackId) as FileRow | null;
}

function facet<T>(db: Database, trackId: string, key: string): T | null {
	const row = db.prepare(`SELECT value FROM source_facets WHERE entity_kind = 'track' AND entity_id = ? AND source = 'rekordbox' AND key = ?`).get(trackId, key) as { value: string } | null;
	if (!row) return null;
	try {
		return JSON.parse(row.value) as T;
	} catch {
		return null;
	}
}

/** Files without a stored shift (no grid) still need one for rekordbox's cues; ffprobe once per file. */
const shiftCache = new Map<string, number>();
function shiftFor(file: FileRow, stored: number | undefined): number {
	if (stored !== undefined) return stored;
	let s = shiftCache.get(file.id);
	if (s === undefined) {
		s = file.present ? rekordboxShiftMs(file.path) : 0;
		shiftCache.set(file.id, s);
	}
	return s;
}

/** A fixed grid from any beat on it: moved to the first beat at or after zero, bar place carried along. */
function gridFrom(beatMs: number, beatInBar: number, periodMs: number, bpm: number, source: DeckGrid['source']): DeckGrid {
	const k = Math.ceil(-beatMs / periodMs);
	const firstBeatMs = beatMs + k * periodMs;
	const firstBeatInBar = ((((beatInBar - 1 + k) % 4) + 4) % 4) + 1;
	return { periodMs, firstBeatMs, firstBeatInBar, bpm, tempoCenti: Math.round(bpm * 100), source };
}

export function deckTrack(db: Database, trackId: string, fileId?: string): DeckTrack | null {
	const track = db.prepare(`SELECT id, duration_ms FROM track WHERE id = ?`).get(trackId) as { id: string; duration_ms: number | null } | null;
	if (!track) return null;
	const file = fileFor(db, trackId, fileId);
	const base: DeckTrack = { trackId, fileId: file?.id ?? null, durationMs: track.duration_ms, status: 'no_file', grid: null, cues: [], cueSource: null, waveformUrl: null };
	if (!file) return base;

	const a = loadAnalysis(db, file.id, { waveforms: false });
	// Only rekordbox's grid and cues need this; ffprobe when there's no stored shift, so not for every open.
	const shift = () => shiftFor(file, a?.grid?.shiftMs);
	const out: DeckTrack = {
		...base,
		durationMs: a?.durationMs ?? track.duration_ms,
		// `present` only changes on a library sync; an unplugged drive shows up here first.
		status: !file.present || !existsSync(file.path) ? 'missing' : a ? a.status : 'pending',
	};
	const analysedAt = a ? (db.prepare(`SELECT analysed_at, has_waveform FROM file_analysis WHERE file_id = ?`).get(file.id) as { analysed_at: string; has_waveform: number }) : null;
	if (analysedAt?.has_waveform) out.waveformUrl = `/api/deck/waveform/${encodeURIComponent(file.id)}?v=${encodeURIComponent(analysedAt.analysed_at)}`;

	const rbGrid = facet<GridSection[]>(db, trackId, 'grid');
	if (bpmSource() === 'rekordbox' && rbGrid?.length) {
		const s = rbGrid[0];
		out.grid = gridFrom(s.start * 1000 - shift(), s.beat, 60000 / s.bpm, Math.round(s.bpm * 100) / 100, 'rekordbox');
	} else if (a?.grid && out.durationMs) {
		const beats = beatsFromStored(a.grid, out.durationMs);
		if (beats.length) out.grid = gridFrom(beats[0].timeMs - a.grid.shiftMs, beats[0].beatInBar, 6_000_000 / beats[0].tempoCenti, beats[0].tempoCenti / 100, 'booth');
	}

	const cues = facet<Cue[]>(db, trackId, 'cues');
	if (cues?.length) {
		out.cueSource = 'rekordbox';
		const sh = shift();
		out.cues = cues.map((c): DeckCue => ({ ms: c.start * 1000 - sh, num: c.num, name: c.name ?? '', rgb: c.colour ? [c.colour[1], c.colour[2], c.colour[3]] : (c.rgb ?? null) }));
	}
	return out;
}
