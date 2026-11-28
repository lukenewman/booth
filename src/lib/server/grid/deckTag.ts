/**
 * The grid edit and Booth's cues as one Booth tag field (BOOTH_DECK), so a library
 * rebuilt from managed files keeps them. Compact JSON, times on the decoded-audio
 * clock (file-relative: right for the file it's in). Rounded and ordered so the
 * same state always encodes to the same string, which is what lets the startup
 * check compare it like any other field.
 *   {"v":1,"g":[tempoCenti, firstBeatMs, firstBeatInBar, "e"|"c", "b"|"r"|"n"],"c":[[num, ms, name, "rrggbb"|"", loopEndMs?], …]}
 * "g" absent: no grid edit. "c" absent: no Booth cue set ("c":[] is every cue deleted).
 */
import type { DeckCue, GridEditKind, GridSpec } from '$lib/deck/types';
import type { StoredGridEdit } from './edits';

const KIND = { edited: 'e', confirmed: 'c' } as const;
const BASE = { booth: 'b', rekordbox: 'r', none: 'n' } as const;
const r = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const hex = (rgb: [number, number, number] | null) => (rgb ? rgb.map((x) => x.toString(16).padStart(2, '0')).join('') : '');
const unhex = (s: string): [number, number, number] | null => (/^[0-9a-f]{6}$/.test(s) ? [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)) as [number, number, number] : null);
const sorted = (cues: DeckCue[]) => [...cues].sort((a, b) => (a.num < 0) !== (b.num < 0) ? (a.num < 0 ? 1 : -1) : a.num >= 0 ? a.num - b.num : a.ms - b.ms || (a.end ?? 0) - (b.end ?? 0));

export function encodeDeckTag(grid: Pick<StoredGridEdit, 'tempoCenti' | 'firstBeatMs' | 'firstBeatInBar' | 'kind' | 'base'> | null, cues: DeckCue[] | null): string | undefined {
	if (!grid && !cues) return undefined;
	const out: { v: 1; g?: unknown[]; c?: unknown[] } = { v: 1 };
	if (grid) out.g = [grid.tempoCenti, r(grid.firstBeatMs, 3), grid.firstBeatInBar, KIND[grid.kind], BASE[grid.base]];
	if (cues) out.c = sorted(cues).map((c) => (c.end !== undefined ? [c.num, r(c.ms, 1), c.name, hex(c.rgb), r(c.end, 1)] : [c.num, r(c.ms, 1), c.name, hex(c.rgb)]));
	return JSON.stringify(out);
}

export function decodeDeckTag(s: string | undefined): { grid: (GridSpec & { kind: GridEditKind; base: StoredGridEdit['base'] }) | null; cues: DeckCue[] | null } | null {
	if (!s) return null;
	try {
		const v = JSON.parse(s);
		if (v?.v !== 1) return null;
		const kind = (Object.entries(KIND).find(([, x]) => x === v.g?.[3])?.[0] ?? 'edited') as GridEditKind;
		const base = (Object.entries(BASE).find(([, x]) => x === v.g?.[4])?.[0] ?? 'none') as StoredGridEdit['base'];
		const grid = Array.isArray(v.g) ? { tempoCenti: Number(v.g[0]), firstBeatMs: Number(v.g[1]), firstBeatInBar: Number(v.g[2]), kind, base } : null;
		const cues = Array.isArray(v.c) ? (v.c as unknown[][]).map((c): DeckCue => ({ num: Number(c[0]), ms: Number(c[1]), name: String(c[2] ?? ''), rgb: unhex(String(c[3] ?? '')), ...(c[4] != null ? { end: Number(c[4]) } : {}) })) : null;
		return { grid, cues };
	} catch {
		return null;
	}
}
