// What a playlist import did, in words. Shared by the import panel, connecting iTunes and the first run.
export interface ImportSummary { playlists: number; folders: number; tracks: number; missing: number; duplicates: number }

export function importSummary(s: ImportSummary): string {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const said = [`Imported ${n(s.playlists, 'playlist')} and ${n(s.tracks, 'track')}.`];
  if (s.missing) said.push(`${n(s.missing, 'track')} Booth doesn’t have ${s.missing === 1 ? 'is' : 'are'} kept as missing; add ${s.missing === 1 ? 'its' : 'their'} folder in Sources to connect ${s.missing === 1 ? 'it' : 'them'}.`);
  if (s.duplicates) said.push(`${n(s.duplicates, 'duplicate entry', 'duplicate entries')} left out.`);
  return said.join(' ');
}
