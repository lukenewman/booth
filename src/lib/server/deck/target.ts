/** The file a deck edit applies to: this track's, and editable (reachable, analysed, with a waveform). */
import { error } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import { deckTrack } from './deckData';
import { fileBelongsTo, playingFile } from '../grid/edits';

/** The file "Mark ready" applies to: only needs to be this track's. Marking is for the tracks Booth can't check (no waveform, analysis failed), so editability isn't asked. */
export function readyTarget(db: Database, trackId: string, fileId: string | null) {
	if (!fileId || !fileBelongsTo(db, trackId, fileId)) throw error(404, 'Not this track’s file');
	const file = playingFile(db, trackId, fileId);
	if (!file) throw error(404, 'File not found');
	return { file };
}

export function editTarget(db: Database, trackId: string, fileId: string | null) {
	if (!fileId || !fileBelongsTo(db, trackId, fileId)) throw error(404, 'Not this track’s file');
	const before = deckTrack(db, trackId, fileId);
	if (!before) throw error(404, 'Track not found');
	if (!before.editable) throw error(409, 'Editing is off for this file');
	return { file: playingFile(db, trackId, fileId)!, before };
}
