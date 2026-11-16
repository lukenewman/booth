/**
 * Facet keys are stored as camelCase identifiers ("dateAddedReported"); the
 * source panels show them as words. A few keys need more than splitting to
 * say what they mean, so they get a name of their own.
 */
const NAMES: Record<string, string> = {
  bpmAnalyzed: 'bpm (analyzed)',
  bpmAnalyzedConfidence: 'analyzed bpm confidence',
  dateAddedReported: 'date added (Apple Music)',
  dateAddedOrigin: 'date added from',
  sourceDiscogsReleaseId: 'discogs release id',
  discogsPosition: 'position',
};

export function facetLabel(key: string): string {
  return NAMES[key] ?? key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * A stored facet value (JSON) as people read it: strings without quote marks,
 * lists joined, full timestamps as the local date. Anything else as stored.
 */
export function facetValue(raw: string): string {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return raw; }
  if (typeof v === 'string') {
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v)) {
      const d = new Date(v);
      if (!isNaN(d.getTime())) return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    return v;
  }
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object' || x === null)) return v.join(', ');
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return raw;
}
