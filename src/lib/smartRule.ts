import { GENRES, display } from '$lib/genres';
import type { GenreFilter } from '$lib/genreFilter';
import { bpmRangeSummary, normaliseBpmRange, type BpmRange } from '$lib/bpmFilter';

/**
 * A smart playlist's rule. Evaluated against tracks every time the playlist is
 * opened — never stored as membership, so it can't go stale and needs no relink.
 */
export interface SmartRule {
  genres?: { include: string[]; exclude: string[] };
  styles?: { include: string[]; exclude: string[] };
  /** true: starred only. false: unstarred only. Absent: either. */
  starred?: boolean;
  added?: AddedRule;
  /** Tempo range, ends included; a track with no BPM never matches. */
  bpm?: BpmRange;
}

export type AddedUnit = 'day' | 'week' | 'month';
export const ADDED_UNITS: readonly AddedUnit[] = ['day', 'week', 'month'];

/**
 * When a track was added (Booth's effective date: recovered, reported or
 * witnessed). Dates are calendar days in local time. `last` is rolling — it is
 * resolved against the clock each time the rule is evaluated, so "last 30 days"
 * stays current. `before`/`after` exclude the day itself; `between` includes both.
 */
export type AddedRule =
  | { mode: 'last'; n: number; unit: AddedUnit }
  | { mode: 'before' | 'after'; date: string }
  | { mode: 'between'; from: string; to: string };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDay(x: unknown): x is string {
  if (typeof x !== 'string' || !DAY_RE.test(x)) return false;
  const [y, m, d] = x.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function localMidnight(day: string, plusDays = 0): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d + plusDays);
}

function validateAdded(x: unknown): AddedRule | null | undefined {
  if (x === undefined) return undefined;
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  switch (o.mode) {
    case 'last':
      if (!Number.isInteger(o.n) || (o.n as number) < 1 || (o.n as number) > 9999) return null;
      if (!ADDED_UNITS.includes(o.unit as AddedUnit)) return null;
      return { mode: 'last', n: o.n as number, unit: o.unit as AddedUnit };
    case 'before':
    case 'after':
      return isDay(o.date) ? { mode: o.mode, date: o.date } : null;
    case 'between': {
      if (!isDay(o.from) || !isDay(o.to)) return null;
      const [from, to] = o.from <= o.to ? [o.from, o.to] : [o.to, o.from];
      return { mode: 'between', from, to };
    }
    default:
      return null;
  }
}

/**
 * The rule's date range as instants: added at or after `from`, strictly before
 * `until`. Either may be absent. `now` is injectable for tests.
 */
export function addedBounds(a: AddedRule, now = new Date()): { from?: Date; until?: Date } {
  switch (a.mode) {
    case 'last': {
      const from = new Date(now);
      if (a.unit === 'month') {
        // Clamp to the target month's last day: 31 Mar minus a month is 28/29 Feb, not 3 Mar.
        const day = from.getDate();
        from.setDate(1);
        from.setMonth(from.getMonth() - a.n);
        from.setDate(Math.min(day, new Date(from.getFullYear(), from.getMonth() + 1, 0).getDate()));
      } else from.setDate(from.getDate() - a.n * (a.unit === 'week' ? 7 : 1));
      return { from };
    }
    case 'before':
      return { until: localMidnight(a.date) };
    case 'after':
      return { from: localMidnight(a.date, 1) };
    case 'between':
      return { from: localMidnight(a.from), until: localMidnight(a.to, 1) };
  }
}

function strList(x: unknown): string[] | null {
  if (!Array.isArray(x)) return null;
  if (!x.every((s) => typeof s === 'string' && s.trim() && s.length <= 60)) return null;
  return [...new Set(x as string[])];
}

function sel(x: unknown, allowed?: readonly string[]): { include: string[]; exclude: string[] } | null | undefined {
  if (x === undefined) return undefined;
  if (!x || typeof x !== 'object') return null;
  const o = x as { include?: unknown; exclude?: unknown };
  const include = strList(o.include ?? []);
  const exclude = strList(o.exclude ?? []);
  if (!include || !exclude) return null;
  if (allowed && [...include, ...exclude].some((g) => !allowed.includes(g))) return null;
  return { include, exclude };
}

/** The rule, normalised, or null when anything about it is invalid. */
export function validateRule(raw: unknown): SmartRule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const genres = sel(r.genres, GENRES);
  const styles = sel(r.styles);
  if (genres === null || styles === null) return null;
  if (r.starred !== undefined && typeof r.starred !== 'boolean') return null;
  const added = validateAdded(r.added);
  if (added === null) return null;
  let bpm: BpmRange | undefined;
  if (r.bpm !== undefined) {
    if (!r.bpm || typeof r.bpm !== 'object') return null;
    const b = r.bpm as Record<string, unknown>;
    for (const v of [b.min, b.max]) if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) return null;
    bpm = normaliseBpmRange(b.min, b.max);
  }
  return {
    ...(genres && { genres }),
    ...(styles && { styles }),
    ...(typeof r.starred === 'boolean' && { starred: r.starred }),
    ...(added && { added }),
    ...(bpm && { bpm }),
  };
}

export function isEmptyRule(r: SmartRule): boolean {
  return (
    r.starred === undefined &&
    !r.added && !r.bpm &&
    !r.genres?.include.length && !r.genres?.exclude.length &&
    !r.styles?.include.length && !r.styles?.exclude.length
  );
}

export function ruleToFilter(r: SmartRule): GenreFilter {
  return { genres: r.genres, styles: r.styles, bpm: r.bpm };
}

export function ruleSummary(r: SmartRule): string {
  const parts: string[] = [];
  if (r.genres?.include.length) parts.push(r.genres.include.map(display).join(' or '));
  for (const g of r.genres?.exclude ?? []) parts.push(`not ${display(g)}`);
  if (r.styles?.include.length) parts.push(r.styles.include.map(display).join(', '));
  for (const s of r.styles?.exclude ?? []) parts.push(`not ${display(s)}`);
  if (r.starred !== undefined) parts.push(r.starred ? 'starred' : 'unstarred');
  if (r.bpm) parts.push(bpmRangeSummary(r.bpm));
  if (r.added) parts.push(addedSummary(r.added));
  return parts.join(' · ') || 'no rule yet';
}

function fmtDay(day: string): string {
  return localMidnight(day).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function addedSummary(a: AddedRule): string {
  switch (a.mode) {
    case 'last':
      return a.n === 1 ? `added in the last ${a.unit}` : `added in the last ${a.n} ${a.unit}s`;
    case 'before':
      return `added before ${fmtDay(a.date)}`;
    case 'after':
      return `added after ${fmtDay(a.date)}`;
    case 'between':
      return `added ${fmtDay(a.from)} – ${fmtDay(a.to)}`;
  }
}
