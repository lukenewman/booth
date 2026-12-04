/**
 * rekordbox's cues and loops come over as imported cue sets when you import with
 * "Import cues and loops" ticked, so the deck, readiness and the stick see one
 * set. A set that is mine (even an empty one) is never touched; an imported one
 * follows the export, and goes when an import has cues unticked. The set is on
 * the decoded-audio clock: rekordbox's times minus the file's shift.
 *
 * An import never writes files' tags: they carry only sets that are mine.
 */
import { createHash } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { loadAnalysis } from '../analysis/store';
import { rekordboxShiftMs } from '../analysis/grid';
import { HOT_CUES, MAX_CUE_NAME } from '$lib/deck/cueEdit';
import type { DeckCue } from '$lib/deck/types';
import type { Cue } from '../cdj/cues';
import { boothCueRowsFor, clearBoothCues, saveBoothCues } from './cues';
import { playingFiles, type PlayingFile } from './edits';
import { hasUsableCues, readImportChoices } from './rekordboxChoice';

/**
 * rekordbox's cues as Booth stores them: times to 0.1 ms, memory cues without
 * colour (the players draw none), names cut to Booth's length, pads past H left
 * out, loops keeping their end.
 */
export function rekordboxCuesAsDeck(cues: Cue[], shiftMs: number): DeckCue[] {
	const r = (x: number) => Math.round(x * 10) / 10;
	return cues.filter((c) => c.num < HOT_CUES).map((c): DeckCue => ({
		ms: r(c.start * 1000 - shiftMs),
		num: c.num,
		name: (c.name ?? '').slice(0, MAX_CUE_NAME),
		rgb: c.num < 0 ? null : c.colour ? [c.colour[1], c.colour[2], c.colour[3]] : (c.rgb ?? null),
		...(c.end !== undefined && c.end > c.start ? { end: r(c.end * 1000 - shiftMs) } : {}),
	}));
}

export interface CueImportResult { added: number; updated: number; removed: number; keptMine: number }

/** Stored analysis first; ffprobe only when the file has none. null: neither (the file is missing and was never analysed). */
export function defaultShift(db: Database, file: PlayingFile): number | null {
	const stored = loadAnalysis(db, file.id, { waveforms: false })?.shiftMs;
	return stored ?? (file.present ? rekordboxShiftMs(file.path) : null);
}

/**
 * Appended to the import key of a set written without the file's offset (its file was missing and
 * never analysed): the times may be off by the offset, so the next import writes the set again
 * once the offset can be worked out, even if rekordbox's cues haven't changed.
 */
const UNSHIFTED = ':unshifted';
const offsetStillUnknown = (db: Database, file: PlayingFile) => !file.present && loadAnalysis(db, file.id, { waveforms: false })?.shiftMs == null;

const CHUNK = 500;

const parseCues = (raw: string | undefined): Cue[] => {
	try {
		const v = raw ? JSON.parse(raw) : [];
		return Array.isArray(v) ? v : [];
	} catch {
		return []; // a broken facet counts as none
	}
};

/**
 * enabled: "Import cues and loops" is ticked; unticked removes every imported set and adds none.
 * cuesByTrack: track id → rekordbox's raw cue JSON, standing in for the stored facets (a preview of a new export).
 * dryRun: count without writing. A dry run doesn't work out shifts, so a keyless imported set
 * (restored from a tag) whose cues would come out the same counts as updated.
 * collect: on a dry run, the files whose set would be written (to work out their offsets beforehand).
 */
export function importRekordboxCues(
	db: Database,
	opts: { enabled: boolean; cuesByTrack?: Map<string, string>; dryRun?: boolean; shiftOf?: (file: PlayingFile) => number | null; collect?: PlayingFile[] },
): CueImportResult {
	const out: CueImportResult = { added: 0, updated: 0, removed: 0, keptMine: 0 };
	const write = !opts.dryRun;

	if (!opts.enabled) {
		out.removed = (db.prepare(`SELECT COUNT(*) AS n FROM cue_set WHERE origin = 'imported'`).get() as { n: number }).n;
		out.keptMine = (db.prepare(`SELECT COUNT(*) AS n FROM cue_set WHERE origin != 'imported'`).get() as { n: number }).n;
		if (write && out.removed) db.prepare(`DELETE FROM cue_set WHERE origin = 'imported'`).run();
		return out;
	}

	let facets = opts.cuesByTrack;
	if (!facets) {
		facets = new Map<string, string>();
		for (const r of db.prepare(`SELECT entity_id, value FROM source_facets WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = 'cues'`).all() as { entity_id: string; value: string }[]) {
			facets.set(r.entity_id, r.value);
		}
	}
	const has = facets;
	// Tracks that already have a set, whether or not rekordbox still lists cues for them.
	const withSets = db
		.prepare(
			`SELECT sl.entity_id AS id FROM source_link sl JOIN cue_set c ON c.file_id = sl.external_id WHERE sl.entity_kind = 'track' AND sl.source = 'local'
			 UNION SELECT mk.entity_id FROM match_key mk JOIN audio_file f ON f.path = mk.key_value JOIN cue_set c ON c.file_id = f.id
			  WHERE mk.entity_kind = 'track' AND mk.key_type = 'file_path'`,
		)
		.all() as { id: string }[];
	const shiftOf = opts.shiftOf ?? ((f: PlayingFile) => defaultShift(db, f));

	// One decision per piece of audio: cue sets are kept per fingerprint, so two tracks on the
	// same audio with different cues would overwrite each other on alternate imports. A track
	// rekordbox gives cues wins, then the lowest file id, then the lowest track id.
	const beats = (t: string, f: PlayingFile, t0: string, f0: PlayingFile) =>
		has.has(t) !== has.has(t0) ? has.has(t) : f.id !== f0.id ? f.id < f0.id : t < t0;
	const groups = new Map<string, { file: PlayingFile; trackId: string }>();
	const allTracks = [...new Set([...has.keys(), ...withSets.map((r) => r.id)])].sort();
	for (let i = 0; i < allTracks.length; i += CHUNK) {
		for (const [trackId, file] of playingFiles(db, allTracks.slice(i, i + CHUNK))) {
			const key = file.fingerprint ? `fp:${file.fingerprint}` : `id:${file.id}`;
			const g = groups.get(key);
			if (!g) groups.set(key, { file, trackId });
			else if (beats(trackId, file, g.trackId, g.file)) Object.assign(g, { file, trackId });
		}
	}
	const deciders = [...groups.values()];

	const apply = () => {
		for (let i = 0; i < deciders.length; i += CHUNK) {
			const part = deciders.slice(i, i + CHUNK);
			const sets = boothCueRowsFor(db, part.map((g) => g.file));
			for (const { file, trackId } of part) {
				const existing = sets.get(file.id);
				if (existing && existing.origin !== 'imported') {
					out.keptMine++;
					continue;
				}
				const raw = has.get(trackId);
				const cues = parseCues(raw);
				// Nothing up to pad H: same as no cues.
				if (!cues.some((c) => c.num < HOT_CUES)) {
					if (existing) {
						if (write) clearBoothCues(db, file);
						out.removed++;
					}
					continue;
				}
				const key = createHash('sha1').update(raw!).digest('hex');
				if (existing && existing.importKey === key) continue;
				// Written without the offset, and it still can't be worked out: writing again would change nothing.
				if (existing && existing.importKey === key + UNSHIFTED && offsetStillUnknown(db, file)) continue;
				if (!write) {
					opts.collect?.push(file);
					if (existing) out.updated++;
					else out.added++;
					continue;
				}
				const shift = shiftOf(file);
				const deck = rekordboxCuesAsDeck(cues, shift ?? 0);
				saveBoothCues(db, file, deck, 'imported', shift === null ? key + UNSHIFTED : key);
				// A set restored from a tag has no key; saving the key alone changes nothing you'd see.
				if (existing && JSON.stringify(existing.cues) === JSON.stringify(deck)) continue;
				if (existing) out.updated++;
				else out.added++;
			}
		}
	};
	if (write) db.transaction(apply)();
	else apply();
	return out;
}

/**
 * Undoing your first edit to a set rekordbox's import brought over: the imported set comes back, as it
 * would from an import now, so later rekordbox changes keep coming in. Nothing when the saved choices
 * don't bring cues, or no track on this audio has rekordbox cues up to pad H.
 */
export function restoreImportedCues(db: Database, file: PlayingFile, trackIds: string[]): boolean {
	if (!readImportChoices(db)?.cues || !trackIds.length) return false;
	const facets = rekordboxCueFacets(db, trackIds);
	const raw = [...trackIds].sort().map((t) => facets.get(t)).find((r) => hasUsableCues(r));
	if (!raw) return false;
	const shift = defaultShift(db, file);
	const key = createHash('sha1').update(raw).digest('hex');
	saveBoothCues(db, file, rekordboxCuesAsDeck(parseCues(raw), shift ?? 0), 'imported', shift === null ? key + UNSHIFTED : key);
	return true;
}

function rekordboxCueFacets(db: Database, trackIds: string[]): Map<string, string> {
	const rows = db
		.prepare(`SELECT entity_id, value FROM source_facets WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = 'cues' AND entity_id IN (${trackIds.map(() => '?').join(',')})`)
		.all(...trackIds) as { entity_id: string; value: string }[];
	return new Map(rows.map((r) => [r.entity_id, r.value]));
}
