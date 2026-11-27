/** The file a deck edit applies to: this track's, and editable (reachable, analysed, with a waveform). */
import { error } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import { deckTrack } from './deckData';
import { fileBelongsTo, playingFile } from '../grid/edits';

export function editTarget(db: Database, trackId: string, fileId: string | null) {
	if (!fileId || !fileBelongsTo(db, trackId, fileId)) throw error(404, 'Not this track’s file');
	const before = deckTrack(db, trackId, fileId);
	if (!before) throw error(404, 'Track not found');
	if (!before.editable) throw error(409, 'Editing is off for this file');
	return { file: playingFile(db, trackId, fileId)!, before };
}
