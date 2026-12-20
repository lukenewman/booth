import type { SourceChoice } from '$lib/firstRun';

/** How the first run draws each source: 24×24 stroke paths and a color. */
export const SOURCE_ICONS: Record<SourceChoice, { paths: string[]; tone: string }> = {
  itunes: { tone: '#6f9fd8', paths: ['M9 18V5l12-2v13', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'] },
  rekordbox: { tone: '#e08fa3', paths: ['M3 5h18v14H3z', 'M13 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M17 9v6'] },
  folder: { tone: '#6fbf73', paths: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z'] },
  discogs: { tone: 'var(--src-discogs)', paths: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'] },
};
