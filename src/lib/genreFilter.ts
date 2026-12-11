import { bpmParam, parseBpmParam, type BpmRange } from './bpmFilter';

/**
 * The library filter bar's value: genre, style and tempo, shared by the client
 * (URL + list requests) and the server (query params). Includes are any-of;
 * excludes only ever match tagged releases (see genreWhere). The BPM range
 * (BOO-271) rides along here so it reaches the URL, play-all and smart
 * playlists through the same path.
 */
export interface GenreFilter {
  genres?: { include: string[]; exclude: string[] };
  styles?: { include: string[]; exclude: string[] };
  untagged?: boolean;
  bpm?: BpmRange;
}

// Repeated params, never comma-joined: "Folk, World, & Country" is one genre.
function split(values: string[]) {
  return {
    include: values.filter((v) => !v.startsWith('-')),
    exclude: values.filter((v) => v.startsWith('-')).map((v) => v.slice(1)),
  };
}

export function parseGenreFilter(params: URLSearchParams): GenreFilter {
  const f: GenreFilter = {};
  const g = params.getAll('genre');
  const s = params.getAll('style');
  if (g.length) f.genres = split(g);
  if (s.length) f.styles = split(s);
  if (params.get('untagged') === '1') f.untagged = true;
  const bpm = parseBpmParam(params.get('bpm'));
  if (bpm) f.bpm = bpm;
  return f;
}

export function genreFilterToParams(f: GenreFilter, params: URLSearchParams): void {
  for (const v of f.genres?.include ?? []) params.append('genre', v);
  for (const v of f.genres?.exclude ?? []) params.append('genre', `-${v}`);
  for (const v of f.styles?.include ?? []) params.append('style', v);
  for (const v of f.styles?.exclude ?? []) params.append('style', `-${v}`);
  if (f.untagged) params.set('untagged', '1');
  if (f.bpm) params.set('bpm', bpmParam(f.bpm));
}

export function isEmptyGenreFilter(f: GenreFilter): boolean {
  return (
    !f.untagged && !f.bpm &&
    !f.genres?.include.length && !f.genres?.exclude.length &&
    !f.styles?.include.length && !f.styles?.exclude.length
  );
}
