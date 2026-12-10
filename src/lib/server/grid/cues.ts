/**
 * Booth's cues per audio file: the whole set, on the decoded-audio clock. Once a
 * file has a set (even an empty one) it is what the deck, readiness and the stick
 * use. A set is mine (you saved it) or imported (rekordbox's, from the last
 * import that brought cues); an import replaces or removes only imported sets,
 * never mine. rekordbox's raw cues stay in the track's facets. Pure SQL (cloud-safe).
 */
import type { Database } from 'bun:sqlite';
import type { DeckCue } from '$lib/deck/types';
import type { Cue } from '../cdj/cues';
import { clearByAudio, rowsByAudio, saveByAudio, type AudioRef } from './perAudio';
import { readImportChoices } from './rekordboxChoice';

/** mine: you saved it in Booth; player: read back from a player's edit on a Booth stick (counts as yours); imported: rekordbox's. */
export type CueOrigin = 'mine' | 'player' | 'imported';
const ORIGINS: readonly string[] = ['mine', 'player', 'imported'] satisfies CueOrigin[];
interface Row { file_id: string; fingerprint: string | null; cues: string; origin: CueOrigin; import_key: string | null }

const parse = (s: string): DeckCue[] => {
	try {
		const v = JSON.parse(s);
		return Array.isArray(v) ? v : [];
	} catch {
		return [];
	}
};

export function boothCuesFor(db: Database, files: AudioRef[]): Map<string, DeckCue[]> {
	const out = new Map<string, DeckCue[]>();
	for (const [id, r] of rowsByAudio<Row>(db, 'cue_set', files)) out.set(id, parse(r.cues));
	return out;
}

/** The sets with where they came from: imported ones may be replaced by a later import, mine never. */
export function boothCueRowsFor(db: Database, files: AudioRef[]): Map<string, { cues: DeckCue[]; origin: CueOrigin; importKey: string | null }> {
	const out = new Map<string, { cues: DeckCue[]; origin: CueOrigin; importKey: string | null }>();
	for (const [id, r] of rowsByAudio<Row>(db, 'cue_set', files)) out.set(id, { cues: parse(r.cues), origin: r.origin ?? 'mine', importKey: r.import_key ?? null });
	return out;
}

export const boothCueSetFor = (db: Database, file: AudioRef): DeckCue[] | null => boothCuesFor(db, [file]).get(file.id) ?? null;

/** origin is checked here, not by the table, so a new origin (cues read back from a player) needs no table rebuild. */
export function saveBoothCues(db: Database, file: AudioRef, cues: DeckCue[], origin: CueOrigin = 'mine', importKey: string | null = null): void {
	if (!ORIGINS.includes(origin)) throw new Error(`unknown cue origin: ${origin}`);
	saveByAudio(db, 'cue_set', file, { cues: JSON.stringify(cues), origin, import_key: importKey });
}

export function clearBoothCues(db: Database, file: AudioRef): void {
	clearByAudio(db, 'cue_set', file);
}

/** rekordbox's cues for tracks, from its collection export (stored at import), on rekordbox's clock. */
export function rekordboxCuesFor(db: Database, trackIds: string[]): Map<string, Cue[]> {
	const out = new Map<string, Cue[]>();
	if (!trackIds.length) return out;
	const rows = db
		.prepare(`SELECT entity_id, value FROM source_facets WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = 'cues' AND entity_id IN (${trackIds.map(() => '?').join(',')})`)
		.all(...trackIds) as { entity_id: string; value: string }[];
	for (const r of rows) {
		try {
			const v = JSON.parse(r.value);
			if (Array.isArray(v)) out.set(r.entity_id, v);
		} catch {
			/* a broken facet counts as none */
		}
	}
	return out;
}

/**
 * rekordbox's raw cues, for tracks without a cue set, only while no import choices are saved: an
 * existing connection's cues keep showing until its first import, which brings them over as
 * imported sets (or leaves them out). After that, the sets are the only cues.
 */
export function rekordboxCuesFallback(db: Database, trackIds: string[]): Map<string, Cue[]> {
	return readImportChoices(db) ? new Map() : rekordboxCuesFor(db, trackIds);
}
