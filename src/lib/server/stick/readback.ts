/**
 * Reading a Booth stick back (BOO-212): for every track the record names with
 * analysis, has its cues or grid changed on the player, in Booth (your edits
 * only), on both sides, or neither, measured against what Booth last wrote.
 * Reads only; nothing is saved. Step 2 calls this from the sync job.
 */
import type { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { indexLocalAnalysis, type LocalAnalysis } from '../cdj/anlz';
import { tracksPlaying } from '../grid/edits';
import { rekordboxGridTracks } from '../grid/rekordboxChoice';
import { rewrittenElsewhere } from './engine';
import type { StickRecord, Wrote } from './record';
import { readStickTrack, sameAnalysis, type StickAnalysis } from './stickAnalysis';
import { analysisKeyFor, type AnalysisTarget } from './trackFiles';
import { wroteNow, yourEdits } from './wrote';

export type ReadBackCase =
	| 'same' // neither side changed
	| 'booth' // only you changed it in Booth (or an older record's key moved and the stick still matches Booth's new files)
	| 'player' // only the player changed it
	| 'both' // changed on both sides: choose screen
	| 'unknown'; // older record, key moved, stick differs from what Booth would write now: "Booth can't tell which side changed"

export interface ReadBackTrack {
	fileId: string;
	usbPath: string;
	case: ReadBackCase;
	stick: StickAnalysis;
	/** What the stick is measured against; null for 'unknown' with nothing to compare (Booth can't build the track's files now). */
	wrote: Wrote | null;
	/** The stick's two cue lists disagree and Booth's didn't: a player that wrote only one of them. */
	listsChanged: boolean;
}

/** The library track behind a stick file, as the sync's selection knows it. */
export type TrackOf = (fileId: string) => { trackId: string; path: string; durationMs: number | null } | undefined;

export interface ReadBack {
	takeover: boolean;
	tracks: ReadBackTrack[];
	unreadable: { fileId: string; usbPath: string; reason: 'missing' | 'no-ext' | 'unreadable' | 'not-in-library' }[];
}

/** trackOf, when it answers, says which track a file plays (the sync's selection); otherwise the read-back looks it up. */
export function readBack(db: Database, root: string, record: StickRecord, opts: { rbIndex?: Map<string, LocalAnalysis[]>; trackOf?: TrackOf } = {}): ReadBack {
	const out: ReadBack = { takeover: false, tracks: [], unreadable: [] };
	// The stick holds rekordbox's data, not Booth's: the takeover warning covers it.
	if (rewrittenElsewhere(join(root, 'PIONEER/rekordbox/export.pdb'), record) !== false) return { ...out, takeover: true };

	const recorded = record.tracks.filter((t) => t.analysisKey !== 'none');
	const trackOf = new Map<string, { trackId: string; path: string; durationMs: number | null }>();
	for (const t of recorded) {
		const given = opts.trackOf?.(t.fileId);
		if (given) {
			trackOf.set(t.fileId, given);
			continue;
		}
		const trackId = tracksPlaying(db, t.fileId)[0];
		const f = db.prepare(`SELECT path FROM audio_file WHERE id = ?`).get(t.fileId) as { path: string } | null;
		if (!trackId || !f) continue;
		const d = db.prepare(`SELECT duration_ms FROM track WHERE id = ?`).get(trackId) as { duration_ms: number | null } | null;
		trackOf.set(t.fileId, { trackId, path: f.path, durationMs: d?.duration_ms ?? null });
	}
	let rbIndex = opts.rbIndex;
	const index = () =>
		(rbIndex ??= rekordboxGridTracks(db, [...new Set([...trackOf.values()].map((x) => x.trackId))]).size ? indexLocalAnalysis() : new Map());

	for (const t of recorded) {
		const read = readStickTrack(root, t.anlz);
		if (!read.ok) {
			out.unreadable.push({ fileId: t.fileId, usbPath: t.usbPath, reason: read.reason });
			continue;
		}
		const lib = trackOf.get(t.fileId);
		if (!lib) {
			out.unreadable.push({ fileId: t.fileId, usbPath: t.usbPath, reason: 'not-in-library' });
			continue;
		}
		const stick = read.analysis;
		const target = (analysisKey: string): AnalysisTarget => ({ fileId: t.fileId, usbPath: t.usbPath, analysisKey, desired: lib });
		const mine = yourEdits(db, t.fileId);
		const push = (c: ReadBackCase, wrote: Wrote | null) =>
			out.tracks.push({ fileId: t.fileId, usbPath: t.usbPath, case: c, stick, wrote, listsChanged: stick.listsDisagree && !wrote?.listsDisagree });
		const classify = (wrote: Wrote, boothChanged: boolean) => {
			const playerChanged = !sameAnalysis(stick, wrote);
			push(playerChanged ? (boothChanged ? 'both' : 'player') : boothChanged ? 'booth' : 'same', wrote);
		};

		if (t.wrote) {
			// Your edits changed, and so did what Booth would write: a set re-saved as yours with the same cues (an undo, a restore) changes neither.
			const editsMoved = mine.cues !== t.wrote.mine.cues || mine.grid !== t.wrote.mine.grid;
			classify(t.wrote, editsMoved && analysisKeyFor(db, t.fileId, lib.trackId, lib.path, lib.durationMs, index()) !== t.analysisKey);
			continue;
		}
		// A record from before the fingerprint: work it out where the key still matches.
		let nowKey: string;
		let now: Wrote | null;
		try {
			nowKey = analysisKeyFor(db, t.fileId, lib.trackId, lib.path, lib.durationMs, index());
			now = wroteNow(db, root, target(nowKey), index());
		} catch {
			// Booth can't build the track's files now (its stick audio or rekordbox's files are gone): it can't tell.
			nowKey = '';
			now = null;
		}
		if (!now) {
			push('unknown', null);
			continue;
		}
		if (nowKey === t.analysisKey) classify(now, false);
		else push(sameAnalysis(stick, now) ? 'booth' : 'unknown', now);
	}
	return out;
}
