/**
 * Booth's cues per audio file: the whole set, on the decoded-audio clock. Once a
 * file has a set (even an empty one) it is what the deck, readiness and the stick
 * use, and a rekordbox import never touches it. rekordbox's cues stay in the
 * track's facets. Pure SQL (cloud-safe).
 */
import type { Database } from 'bun:sqlite';
import type { DeckCue } from '$lib/deck/types';
import type { Cue } from '../cdj/cues';
import { clearByAudio, rowsByAudio, saveByAudio, type AudioRef } from './perAudio';

interface Row { file_id: string; fingerprint: string | null; cues: string }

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

export const boothCueSetFor = (db: Database, file: AudioRef): DeckCue[] | null => boothCuesFor(db, [file]).get(file.id) ?? null;

export function saveBoothCues(db: Database, file: AudioRef, cues: DeckCue[]): void {
	saveByAudio(db, 'cue_set', file, { cues: JSON.stringify(cues) });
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
