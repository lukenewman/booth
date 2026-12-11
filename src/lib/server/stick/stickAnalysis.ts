/**
 * One comparable reading of a stick track's analysis files: the cue set and the
 * grid as a player would see them. Used both to fingerprint what Booth wrote and
 * to read what is on the stick now, so the two are normalised the same way.
 *
 * Cues are a multiset with order ignored (a player may rewrite a list in another
 * order when it only loads a track); never bytes or file dates.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBeatGrid, readSections } from '../cdj/anlz';
import { readCues, readDatCues, type Cue } from '../cdj/cues';

/** colour: rekordbox's colour code byte, null for memory cues. */
export interface StickCue {
	num: number;
	ms: number;
	endMs: number | null;
	name: string;
	colour: number | null;
}

export interface StickGrid {
	tempoCenti: number;
	firstBeatMs: number;
	firstBeatInBar: number;
	/** The player's nudge: the grid it shows is every beat plus this. */
	offsetMs: number;
	variable: boolean;
}

export interface StickAnalysis {
	/** Canonical order: by num, ms, endMs, name, colour. */
	cues: StickCue[];
	/** From the .DAT's PQTZ; null when it has no beats. */
	grid: StickGrid | null;
	/** The .DAT's A–C and memory cues aren't the .EXT's: a player that wrote only one file. */
	listsDisagree: boolean;
	/** The section tags each file holds, sorted, each once. */
	sections: Sections;
	/** A .2EX sits beside the files. Booth never writes one (and removes any when it writes a track), so a player made it. */
	twoEx: boolean;
}

export interface Sections {
	dat: string[];
	ext: string[];
}

const tagsOf = (file: Uint8Array) => [...new Set(readSections(file).sections.map((s) => s.tag))].sort();

export type StickRead = { ok: true; analysis: StickAnalysis } | { ok: false; reason: 'missing' | 'no-ext' | 'unreadable' };

const ms = (s: number) => Math.round(s * 1000);

function cmp(a: StickCue, b: StickCue): number {
	return (
		a.num - b.num ||
		a.ms - b.ms ||
		(a.endMs ?? -1) - (b.endMs ?? -1) ||
		(a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
		(a.colour ?? -1) - (b.colour ?? -1)
	);
}

function stickCue(c: Cue): StickCue {
	return { num: c.num, ms: ms(c.start), endMs: c.end === undefined ? null : ms(c.end), name: c.name, colour: c.num >= 0 ? (c.colour?.[0] ?? null) : null };
}

/** (num, ms, endMs) per cue, sorted: what both files' A–C and memory lists can agree on. */
const listKey = (cues: Cue[]) =>
	cues
		.map((c) => [c.num, ms(c.start), c.end === undefined ? -1 : ms(c.end)].join(':'))
		.sort()
		.join(',');

/**
 * Booth always writes every one of these, so a file without them (or one cut short
 * on a section boundary, which the header's length gives away) won't decode,
 * rather than reading as "no cues" or "no grid".
 */
function checkWhole(file: Uint8Array, kind: string, needs: string[]) {
	const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
	if (file.length < 12 || v.getUint32(8) !== file.length) throw new Error(`${kind} cut short`);
	const tags = new Set(readSections(file).sections.map((s) => s.tag));
	for (const t of needs) if (!tags.has(t)) throw new Error(`${kind} has no ${t}`);
}

/** Throws on a file that won't decode. */
export function readStickAnalysis(files: { dat: Uint8Array; ext: Uint8Array }): StickAnalysis {
	checkWhole(files.dat, '.DAT', ['PQTZ', 'PCOB']);
	checkWhole(files.ext, '.EXT', ['PCO2']);
	const extCues = readCues(files.ext);
	const datCues = readDatCues(files.dat);
	const beats = readBeatGrid(files.dat);
	const first = beats?.beats[0];
	const grid: StickGrid | null = first
		? {
				tempoCenti: first.tempoCenti,
				firstBeatMs: first.timeMs,
				firstBeatInBar: first.beatInBar,
				offsetMs: beats!.offsetMs ?? 0,
				variable: beats!.beats.some((b) => b.tempoCenti !== first.tempoCenti),
			}
		: null;
	return {
		cues: extCues.map(stickCue).sort(cmp),
		grid,
		listsDisagree: listKey(datCues) !== listKey(extCues.filter((c) => c.num < 3)),
		sections: { dat: tagsOf(files.dat), ext: tagsOf(files.ext) },
		twoEx: false,
	};
}

export function readStickTrack(root: string, anlz: { folder: string; stem: string }): StickRead {
	const datPath = join(root, anlz.folder, `${anlz.stem}.DAT`);
	const extPath = join(root, anlz.folder, `${anlz.stem}.EXT`);
	if (!existsSync(datPath)) return { ok: false, reason: 'missing' };
	// Booth always writes both; falling back to the .DAT would lose pads D–H,
	// colours and names and look like a player edit.
	if (!existsSync(extPath)) return { ok: false, reason: 'no-ext' };
	try {
		const analysis = readStickAnalysis({ dat: readFileSync(datPath), ext: readFileSync(extPath) });
		return { ok: true, analysis: { ...analysis, twoEx: existsSync(join(root, anlz.folder, `${anlz.stem}.2EX`)) } };
	} catch {
		return { ok: false, reason: 'unreadable' };
	}
}

export function sameAnalysis(a: Pick<StickAnalysis, 'cues' | 'grid'>, b: Pick<StickAnalysis, 'cues' | 'grid'>): boolean {
	if (a.cues.length !== b.cues.length) return false;
	const as = [...a.cues].sort(cmp);
	const bs = [...b.cues].sort(cmp);
	if (as.some((c, i) => cmp(c, bs[i]) !== 0)) return false;
	if (a.grid === null || b.grid === null) return a.grid === b.grid;
	return (
		a.grid.tempoCenti === b.grid.tempoCenti &&
		a.grid.firstBeatMs === b.grid.firstBeatMs &&
		a.grid.firstBeatInBar === b.grid.firstBeatInBar &&
		a.grid.offsetMs === b.grid.offsetMs &&
		a.grid.variable === b.grid.variable
	);
}

const mod = (n: number, m: number) => ((n % m) + m) % m;

/** Same cues (times within 1 ms), and the same grid as the player shows it (beats plus nudge), within 1 ms. */
export function samePlayerView(a: Pick<StickAnalysis, 'cues' | 'grid'>, b: Pick<StickAnalysis, 'cues' | 'grid'>): boolean {
	if (a.cues.length !== b.cues.length) return false;
	const as = [...a.cues].sort(cmp);
	const bs = [...b.cues].sort(cmp);
	const near = (x: number | null, y: number | null) => (x === null || y === null ? x === y : Math.abs(x - y) <= 1);
	if (as.some((c, i) => c.num !== bs[i].num || !near(c.ms, bs[i].ms) || !near(c.endMs, bs[i].endMs) || c.name !== bs[i].name || c.colour !== bs[i].colour)) return false;
	if (a.grid === null || b.grid === null) return a.grid === b.grid;
	if (a.grid.tempoCenti !== b.grid.tempoCenti || a.grid.variable !== b.grid.variable) return false;
	// Beat k of b lies k periods from a's first shown beat, and is k beats on in the bar.
	const p = 6_000_000 / a.grid.tempoCenti;
	const at = a.grid.firstBeatMs + a.grid.offsetMs;
	const bt = b.grid.firstBeatMs + b.grid.offsetMs;
	const k = Math.round((bt - at) / p);
	return Math.abs(bt - at - k * p) <= 1 && mod(a.grid.firstBeatInBar - 1 + k, 4) === mod(b.grid.firstBeatInBar - 1, 4);
}
