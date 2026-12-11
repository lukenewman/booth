/**
 * A BPM range on the library filter and in smart-playlist rules. Either end may
 * be open. Whole numbers, both ends included, matched against the tempo as it is
 * shown rounded: 128.4 is in "122–128", 128.6 is not. A track with no BPM never
 * matches a range.
 */
export interface BpmRange {
  min?: number;
  max?: number;
}

// Same bounds the server's resolver trusts (parseBpm): outside them is a data error.
const LOW = 20;
const HIGH = 400;

function whole(x: unknown): number | undefined {
  const n = typeof x === 'string' ? (x.trim() === '' ? NaN : Number(x)) : typeof x === 'number' ? x : NaN;
  if (!Number.isFinite(n)) return undefined;
  return Math.min(HIGH, Math.max(LOW, Math.round(n)));
}

/** The range, normalised (ends swapped if backwards), or undefined when both ends are open. */
export function normaliseBpmRange(min: unknown, max: unknown): BpmRange | undefined {
  let lo = whole(min);
  let hi = whole(max);
  if (lo === undefined && hi === undefined) return undefined;
  if (lo !== undefined && hi !== undefined && lo > hi) [lo, hi] = [hi, lo];
  return { ...(lo !== undefined && { min: lo }), ...(hi !== undefined && { max: hi }) };
}

/** `?bpm=122-128`, `?bpm=122-` (at least), `?bpm=-128` (at most), `?bpm=125` (exactly). */
export function parseBpmParam(v: string | null): BpmRange | undefined {
  if (!v) return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)?\s*(-)?\s*(\d+(?:\.\d+)?)?\s*$/.exec(v);
  if (!m) return undefined;
  const [, a, dash, b] = m;
  if (!dash) return normaliseBpmRange(a, a);
  return normaliseBpmRange(a, b);
}

export function bpmParam(r: BpmRange): string {
  if (r.min !== undefined && r.min === r.max) return String(r.min);
  return `${r.min ?? ''}-${r.max ?? ''}`;
}

export function inBpmRange(bpm: number, r: BpmRange): boolean {
  const v = Math.round(bpm);
  return (r.min === undefined || v >= r.min) && (r.max === undefined || v <= r.max);
}

/** "122–128 BPM", "at least 122 BPM", "up to 128 BPM", "125 BPM". */
export function bpmRangeSummary(r: BpmRange): string {
  if (r.min !== undefined && r.max !== undefined) return r.min === r.max ? `${r.min} BPM` : `${r.min}–${r.max} BPM`;
  if (r.min !== undefined) return `at least ${r.min} BPM`;
  return `up to ${r.max} BPM`;
}
