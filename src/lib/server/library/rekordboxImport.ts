/**
 * Importing rekordbox's collection export, only when you ask (BOO-146). A preview says what an
 * import would change; a run saves your choices, writes rekordbox's facts, brings cues over as
 * imported sets (or removes them, with cues unticked) and refreshes the grid comparisons.
 * Library syncs never read the export, only Booth's copy of it (rekordboxJob.ts).
 */
import type { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { readRekordboxCollection, type GridSection, type RekordboxTrack } from '../cdj/rekordbox-xml';
import { loadAnalysis } from '../analysis/store';
import { rekordboxShiftMsAsync } from '../analysis/grid';
import { compareOne, refreshComparisons } from '../grid/compareStore';
import { playingFiles, type PlayingFile } from '../grid/edits';
import { defaultShift, importRekordboxCues, type CueImportResult } from '../grid/importCues';
import { DEFAULT_CHOICES, readImportChoices, saveImportChoices, type ImportChoices } from '../grid/rekordboxChoice';
import { importRekordbox, matchExport, type RekordboxImportSummary } from './rekordbox';

export interface ImportPreview {
	path: string;
	modifiedAt: string;
	entries: number;
	matched: number;
	unmatchedCount: number;
	/** What ticking "Import cues and loops" would do now; removedIfOff: the imported sets unticking it would remove. */
	cueSets: { added: number; changed: number; keptMine: number; removedIfOff: number };
	/** Tracks both have analysed (M), and those whose grids differ (N). */
	grids: { disagree: number; compared: number };
	/** The saved choices, or the defaults when none are saved yet. */
	choices: ImportChoices;
	saved: boolean;
}

export type RekordboxRunSummary = RekordboxImportSummary & { cues: CueImportResult };

const CHUNK = 500;

/** The export couldn't be read or parsed; anything else going wrong in an import is not the file's fault. */
export class UnreadableExport extends Error {}

// The parse is the slow part of a preview: kept per path and file time, so reopening the dialog is quick.
let parsed: { key: string; tracks: RekordboxTrack[] } | null = null;
function readExport(path: string): { tracks: RekordboxTrack[]; modifiedAt: string } {
	try {
		const { mtime, size } = statSync(path);
		const modifiedAt = mtime.toISOString();
		const key = `${path}\n${modifiedAt}\n${size}`;
		if (parsed?.key !== key) parsed = { key, tracks: readRekordboxCollection(path) };
		return { tracks: parsed.tracks, modifiedAt };
	} catch (e) {
		throw new UnreadableExport(e instanceof Error ? e.message : String(e));
	}
}

export function previewRekordboxImport(db: Database, path: string): ImportPreview {
	const { tracks, modifiedAt } = readExport(path);
	const { summary, factsByTrack } = matchExport(db, path, tracks);

	// Stringified as the facets store them, so the import keys match a later run's.
	const cuesByTrack = new Map<string, string>();
	for (const [t, f] of factsByTrack) if (f.cues) cuesByTrack.set(t, JSON.stringify(f.cues));
	const c = importRekordboxCues(db, { enabled: true, cuesByTrack, dryRun: true });
	const off = importRekordboxCues(db, { enabled: false, dryRun: true });

	let compared = 0;
	let disagree = 0;
	const withGrid = [...factsByTrack].filter(([, f]) => Array.isArray(f.grid) && f.grid.length).map(([t]) => t);
	for (let i = 0; i < withGrid.length; i += CHUNK) {
		const ids = withGrid.slice(i, i + CHUNK);
		const files = playingFiles(db, ids);
		for (const t of ids) {
			const file = files.get(t);
			const cmp = file ? compareOne(db, file, t, factsByTrack.get(t)!.grid as GridSection[]) : null;
			if (!cmp) continue;
			compared++;
			if (cmp.diff !== 'agree') disagree++;
		}
	}

	const saved = readImportChoices(db);
	return {
		path,
		modifiedAt,
		entries: summary.entries,
		matched: summary.matched,
		unmatchedCount: summary.unmatchedCount,
		cueSets: { added: c.added, changed: c.updated, keptMine: c.keptMine, removedIfOff: off.removed },
		grids: { disagree, compared },
		choices: saved ?? DEFAULT_CHOICES,
		saved: !!saved,
	};
}

const PROBES = 8;

/**
 * Offsets for the files whose imported cue set would be written and that Booth hasn't analysed, worked
 * out with ffprobe off the main thread before anything is written: a few thousand unanalysed files
 * would otherwise block the server inside the write.
 */
async function shiftsFor(db: Database, cuesByTrack: Map<string, string>, shiftMs: (path: string) => Promise<number>): Promise<Map<string, number>> {
	const files: PlayingFile[] = [];
	importRekordboxCues(db, { enabled: true, cuesByTrack, dryRun: true, collect: files });
	const need = files.filter((f) => f.present && loadAnalysis(db, f.id, { waveforms: false })?.shiftMs == null);
	const out = new Map<string, number>();
	let next = 0;
	await Promise.all(Array.from({ length: Math.min(PROBES, need.length) }, async () => {
		while (next < need.length) {
			const f = need[next++];
			out.set(f.id, await shiftMs(f.path));
		}
	}));
	return out;
}

/**
 * Throws on a missing or unreadable export before anything is saved. The writes (choices, facts, cues,
 * the last-import record) are one transaction: a failure partway leaves nothing of the run.
 */
export async function runRekordboxImport(
	db: Database,
	path: string,
	choices: ImportChoices,
	deps: {
		shiftMs?: (path: string) => Promise<number>;
		/** Booth's copy of the export, read in its place; `path` is still the one to name. */
		readFrom?: string;
		/** Nothing new was imported, only tracks added since: the last import stays as old as it is. */
		keepDate?: boolean;
	} = {},
): Promise<RekordboxRunSummary> {
	const { tracks } = readExport(deps.readFrom ?? path);
	let shifts = new Map<string, number>();
	if (choices.cues) {
		const cuesByTrack = new Map<string, string>();
		for (const [t, f] of matchExport(db, path, tracks).factsByTrack) if (f.cues) cuesByTrack.set(t, JSON.stringify(f.cues));
		shifts = await shiftsFor(db, cuesByTrack, deps.shiftMs ?? rekordboxShiftMsAsync);
	}
	const out = db.transaction((): RekordboxRunSummary => {
		saveImportChoices(db, choices);
		const summary = importRekordbox(db, path, tracks);
		const cues = importRekordboxCues(db, { enabled: choices.cues, shiftOf: (f) => shifts.get(f.id) ?? defaultShift(db, f) });
		const run: RekordboxRunSummary = { ...summary, cues };
		db.prepare(
			`INSERT INTO source_state (source, last_synced_at, last_summary) VALUES ('rekordbox', strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?1)
			 ON CONFLICT(source) DO UPDATE SET last_summary = ?1, last_synced_at = CASE WHEN ?2 THEN COALESCE(last_synced_at, excluded.last_synced_at) ELSE excluded.last_synced_at END`,
		).run(JSON.stringify(run), deps.keepDate ? 1 : 0);
		return run;
	})();
	try {
		refreshComparisons(db);
	} catch (e) {
		// The import stands; the comparisons catch up at the next import or analysis.
		console.warn('[rekordbox] refreshing grid comparisons failed:', e);
	}
	return out;
}
