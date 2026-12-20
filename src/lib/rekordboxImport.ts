// What an import from rekordbox says, before, during and after (BOO-341). Shared by Settings and the first run.
import { importSummary } from './playlistImport';
import type { ImportState, TracksPreview } from './server/library/rekordboxJob';
import type { Bring, Leaving, PickedPlaylist } from './server/library/rekordboxTracks';

export type { Bring, ImportState, PickedPlaylist, TracksPreview };

const n = (x: number) => x.toLocaleString('en-US');
const tracks = (x: number) => `${n(x)} track${x === 1 ? '' : 's'}`;

const missingFiles = (x: number, can: string, then = '') =>
  x === 1
    ? `1 track’s file ${can} be found${then && ', so it won’t come in'}. If it’s on a drive, plug it in and import again.`
    : `${tracks(x)}’ files ${can} be found${then && ', so they won’t come in'}. If they’re on a drive, plug it in and import again.`;

function leavingLine(l: Leaving): string {
  if (l.tracks === 1) {
    const has = [l.starred && 'has a star', l.withNotes && 'has a note', l.inPlaylists && 'is in a playlist'].filter((x): x is string => !!x);
    const said = has.length ? ` It ${has.length > 1 ? `${has.slice(0, -1).join(', ')} and ${has.at(-1)}` : has[0]}.` : '';
    return `1 track is no longer in rekordbox and will leave Booth.${said} Its file stays where it is.`;
  }
  const have = [
    l.starred && `${n(l.starred)} ${l.starred === 1 ? 'has a star' : 'have stars'}`,
    l.withNotes && `${n(l.withNotes)} ${l.withNotes === 1 ? 'has a note' : 'have notes'}`,
    l.inPlaylists && `${n(l.inPlaylists)} ${l.inPlaylists === 1 ? 'is in a playlist' : 'are in playlists'}`,
  ].filter((x): x is string => !!x);
  return `${tracks(l.tracks)} are no longer in rekordbox and will leave Booth.${have.length ? ` ${have.join(', ')}.` : ''} Their files stay where they are.`;
}

/** The lines under the choice: what comes in, and what to know first. */
export function trackLines(bring: Bring, p: TracksPreview): string[] {
  const out: string[] = [];
  if (bring.kind === 'none') out.push('No tracks will be added.');
  else if (bring.kind === 'library' || bring.picked.length) out.push(p.newTracks ? `Brings in ${n(p.newTracks)} new track${p.newTracks === 1 ? '' : 's'}. Files stay where they are.` : 'No new tracks to bring in.');
  if (p.missingFiles) out.push(missingFiles(p.missingFiles, 'can’t', 'so'));
  if (p.gone.length) out.push(`Not in this export any more: ${p.gone.map((g) => `“${g}”`).join(', ')}. If you renamed ${p.gone.length === 1 ? 'it, pick it' : 'them, pick them'} again.`);
  if (p.leaving.tracks) out.push(leavingLine(p.leaving));
  if (p.olderThanLast) out.push('This export is older than the last one you imported.');
  return out;
}

export const importRunning = (s: ImportState): boolean => s.phase === 'tracks' || s.phase === 'cues' || s.phase === 'playlists';

/** The step a running import is on; before the first, the export is being read. */
export function importProgress(s: ImportState): string {
  switch (s.phase) {
    case 'tracks': return s.newTracks ? `Bringing in ${tracks(s.newTracks)}…` : 'Checking your tracks…';
    case 'cues': return 'Bringing in cues and grids…';
    case 'playlists': return 'Copying playlists…';
    default: return 'Reading the export…';
  }
}

export function importResult(s: Extract<ImportState, { phase: 'done' }>): string[] {
  const out = [s.newTracks ? `Brought in ${n(s.newTracks)} new track${s.newTracks === 1 ? '' : 's'}.` : 'No new tracks came in.'];
  if (s.left) out.push(`${tracks(s.left)} left Booth.`);
  if (s.missingFiles) out.push(missingFiles(s.missingFiles, 'couldn’t'));
  if (s.playlists) out.push(importSummary(s.playlists));
  return out;
}

const FAILED_AT: Record<Extract<ImportState, { phase: 'failed' }>['step'], string> = {
  export: 'Booth couldn’t read the export. Export it again from rekordbox (File > Export Collection in xml format).',
  tracks: 'The tracks didn’t come in.',
  cues: 'Your tracks are in, but their cues and grids didn’t come over.',
  playlists: 'Your tracks and cues are in, but the playlists weren’t copied.',
  interrupted: 'The import didn’t finish.',
};
export function importFailed(s: Extract<ImportState, { phase: 'failed' }>): string {
  // What went wrong reading the file is for the log; the way out is the same.
  return s.message && s.step !== 'export' ? `${FAILED_AT[s.step]} ${s.message}` : FAILED_AT[s.step];
}

/** Why the server wouldn't start, in words. */
export const IMPORT_PROBLEMS: Record<string, string> = {
  not_connected: 'Booth isn’t connected to rekordbox.',
  missing: 'The export isn’t there any more. In rekordbox, choose File > Export Collection in xml format.',
  no_permission: 'macOS won’t let Booth read the export.',
  not_an_export: FAILED_AT.export,
  changed: 'The export changed. Check the numbers again.',
  another_library: 'This export looks like a different rekordbox library. Check the numbers again.',
  unreachable: 'Booth didn’t answer. Try again.',
};
export const importProblem = (problem: string | null | undefined): string => IMPORT_PROBLEMS[problem ?? ''] ?? 'Something went wrong. Nothing was changed.';

/** The fewest picks that cover what was ticked: a folder ticked whole stands for everything in it. */
export function pickedCover(items: { sourceId: string; name: string; parentId: string | null }[], playlistIds: string[], folderIds: string[]): PickedPlaylist[] {
  const byId = new Map(items.map((i) => [i.sourceId, i]));
  const folders = new Set(folderIds);
  const covered = (id: string | null): boolean => id !== null && (folders.has(id) || covered(byId.get(id)?.parentId ?? null));
  return [...folderIds, ...playlistIds].flatMap((id) => {
    const it = byId.get(id);
    return it && !covered(it.parentId) ? [{ id, name: it.name }] : [];
  });
}
