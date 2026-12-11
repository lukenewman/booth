/**
 * Reading a Booth stick back (BOO-212): for every track the record names with
 * analysis, has its cues or grid changed on the player, in Booth (your edits
 * only), on both sides, or neither, measured against what Booth last wrote.
 * Reads only; nothing is saved. Step 2 calls this from the sync job.
 */
import type { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { indexLocalAnalysis, type LocalAnalysis } from '../cdj/anlz';
import { BUILT_SECTIONS } from '../cdj/anlzBuild';
import { tracksPlaying } from '../grid/edits';
import { rekordboxGridTracks } from '../grid/rekordboxChoice';
import { rewrittenElsewhere } from './engine';
import type { StickRecord, Wrote } from './record';
import { readStickTrack, sameAnalysis, samePlayerView, type StickAnalysis, type StickCue } from './stickAnalysis';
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
	/** What the stick's files hold that Booth didn't write and doesn't read ('.EXT PSSI', '.2EX'): a player's work Booth would overwrite. */
	unknownSections: string[];
	/** Pads, colours or names Booth wrote and the player dropped were put back into `stick`. */
	guarded: boolean;
	/** Leave this track exactly as it is on the stick this sync. */
	hold: HoldReason | null;
	/** For the choose screen: what Booth would write now, read back. Only for 'both' and 'unknown'; null when Booth can't build the files. */
	boothNow: Wrote | null;
}

/**
 * unknown-sections: a player saved sections Booth can't read, which rewriting would lose; ahead of the choose screen, since either pick rewrites the files.
 * both / unknown: the choose screen's. lists-changed: a player saved something Booth can't follow yet. variable-nudge: Booth can't write a nudge onto rekordbox's variable-tempo grid yet.
 */
export type HoldReason = 'unknown-sections' | 'both' | 'unknown' | 'lists-changed' | 'variable-nudge';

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
		const target = (analysisKey: string): AnalysisTarget => ({ fileId: t.fileId, usbPath: t.usbPath, analysisKey, desired: lib });
		const mine = yourEdits(db, t.fileId);
		let stick = read.analysis;
		let guarded = false;
		/** Measure against `wrote`: first put back what the player can't show and dropped. */
		const against = (wrote: Wrote) => ({ stick, guarded } = guard(read.analysis, wrote));
		const push = (c: ReadBackCase, wrote: Wrote | null, boothNow: Wrote | null = null) => {
			const listsChanged = stick.listsDisagree && !wrote?.listsDisagree;
			const unknownSections = unknownIn(read.analysis, () => {
				if (wrote?.sections) return wrote.sections;
				// Older records: Booth's builder wrote its own set; rekordbox's files are what Booth copied for the recorded key.
				if (!t.analysisKey.startsWith('rekordbox:')) return BUILT_SECTIONS;
				try {
					return wroteNow(db, root, target(t.analysisKey), index())?.sections ?? null;
				} catch {
					return null;
				}
			});
			const hold: HoldReason | null = unknownSections.length
				? 'unknown-sections'
				: c === 'both' || c === 'unknown'
					? c
					: listsChanged
						? 'lists-changed'
						: c === 'player' && stick.grid?.variable && stick.grid.offsetMs !== 0
							? 'variable-nudge'
							: null;
			const keep = c === 'both' || c === 'unknown' ? boothNow : null;
			out.tracks.push({ fileId: t.fileId, usbPath: t.usbPath, case: c, stick, wrote, listsChanged, unknownSections, guarded, hold, boothNow: keep });
		};
		const nowKey = () => analysisKeyFor(db, t.fileId, lib.trackId, lib.path, lib.durationMs, index());

		if (t.wrote) {
			against(t.wrote);
			// Your edits changed, and so did what Booth would write: a set re-saved as yours with the same cues (an undo, a restore) changes neither.
			const editsMoved = mine.cues !== t.wrote.mine.cues || mine.grid !== t.wrote.mine.grid;
			const key = editsMoved ? nowKey() : t.analysisKey;
			const boothChanged = key !== t.analysisKey;
			const playerChanged = !sameAnalysis(stick, t.wrote);
			if (playerChanged && boothChanged) {
				// Both moved, but Booth may already hold what the player shows (a sync stopped after saving the player's version): settled.
				let now: Wrote | null = null;
				try {
					now = wroteNow(db, root, target(key), index());
				} catch {
					// Can't build it: leave it on hold.
				}
				push(now && samePlayerView(stick, now) ? 'booth' : 'both', t.wrote, now);
			} else push(playerChanged ? 'player' : boothChanged ? 'booth' : 'same', t.wrote);
			continue;
		}
		// A record from before the fingerprint: work it out where the key still matches.
		let key: string;
		let now: Wrote | null;
		try {
			key = nowKey();
			now = wroteNow(db, root, target(key), index());
		} catch {
			// Booth can't build the track's files now (rekordbox's files are gone, say): it can't tell.
			key = '';
			now = null;
		}
		if (!now) {
			push('unknown', null);
			continue;
		}
		against(now);
		const playerChanged = !sameAnalysis(stick, now);
		if (key === t.analysisKey) push(playerChanged ? 'player' : 'same', now);
		else push(playerChanged ? 'unknown' : 'booth', now, now);
	}
	return out;
}

/**
 * Sections on the stick that Booth didn't write, as '.DAT PQT2' or '.2EX'. `wrote` is asked only when the
 * stick holds more than Booth's builder writes; null means Booth can't tell what it wrote, and nothing is flagged.
 */
function unknownIn(stick: StickAnalysis, wrote: () => { dat: readonly string[]; ext: readonly string[] } | null): string[] {
	const extra = (have: readonly string[], ok: readonly string[]) => have.filter((tag) => !ok.includes(tag));
	const out = stick.twoEx ? ['.2EX'] : [];
	if (!extra(stick.sections.dat, BUILT_SECTIONS.dat).length && !extra(stick.sections.ext, BUILT_SECTIONS.ext).length) return out;
	const w = wrote();
	if (!w) return out;
	return [...extra(stick.sections.dat, w.dat).map((tag) => `.DAT ${tag}`), ...extra(stick.sections.ext, w.ext).map((tag) => `.EXT ${tag}`), ...out];
}

const cueOrder = (a: StickCue, b: StickCue) =>
	a.num - b.num || a.ms - b.ms || (a.endMs ?? -1) - (b.endMs ?? -1) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.colour ?? -1) - (b.colour ?? -1);

/**
 * What a player can't show and so can't have deleted, put back from what Booth wrote:
 * pads D–H on an empty pad, and the colour and name of a hot cue left where it was.
 * This assumes a player never deletes what it doesn't show. On a newer player that
 * shows pad E, deleting it would get it back: the safe side until BOO-289 says what
 * the XDJ-700 does when it rewrites a track's lists.
 */
function guard(stick: StickAnalysis, wrote: Wrote): { stick: StickAnalysis; guarded: boolean } {
	let guarded = false;
	const cues = stick.cues.map((c) => {
		if (c.num < 0) return c;
		const w = wrote.cues.find((x) => x.num === c.num && x.ms === c.ms && x.endMs === c.endMs);
		if (!w) return c;
		const colour = !c.colour && w.colour ? w.colour : c.colour;
		const name = c.name === '' && w.name !== '' ? w.name : c.name;
		if (colour === c.colour && name === c.name) return c;
		guarded = true;
		return { ...c, colour, name };
	});
	for (const w of wrote.cues) {
		if (w.num >= 3 && !cues.some((c) => c.num === w.num)) {
			cues.push(w);
			guarded = true;
		}
	}
	return guarded ? { stick: { ...stick, cues: cues.sort(cueOrder) }, guarded } : { stick, guarded };
}
