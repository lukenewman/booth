// Browse's Vinyl / Digital filter. Vinyl = in the Discogs collection, digital =
// Booth has its files; a record that is both shows under either. It maps onto the
// `source` filter every library read already takes, so the server and the play
// queue need nothing of their own.

export interface FormatFilter { vinyl: boolean; digital: boolean }

export const ALL_FORMATS: FormatFilter = { vinyl: true, digital: true };

/** `?format=vinyl` or `?format=digital`; anything else, or nothing, is both. */
export function parseFormatFilter(p: URLSearchParams): FormatFilter {
  const v = p.get('format');
  if (v === 'vinyl') return { vinyl: true, digital: false };
  if (v === 'digital') return { vinyl: false, digital: true };
  return { ...ALL_FORMATS };
}

/** Sets `format` only when exactly one is on; both on is the default and stays out of the URL. */
export function formatFilterToParams(f: FormatFilter, p: URLSearchParams): void {
  if (f.vinyl && !f.digital) p.set('format', 'vinyl');
  else if (f.digital && !f.vinyl) p.set('format', 'digital');
}

/** Flips one toggle; refuses to turn off the last one on, so the filter never empties the list. */
export function toggleFormat(f: FormatFilter, which: 'vinyl' | 'digital'): FormatFilter {
  const next = { ...f, [which]: !f[which] };
  return next.vinyl || next.digital ? next : f;
}

/** The library `source` the filter means, or undefined for no filter. */
export function formatSource(f: FormatFilter): 'discogs' | 'local' | undefined {
  if (f.vinyl && !f.digital) return 'discogs';
  if (f.digital && !f.vinyl) return 'local';
  return undefined;
}
