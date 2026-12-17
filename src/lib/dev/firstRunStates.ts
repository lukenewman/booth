// The first run's states for its gallery (dev only, BOO-205), in the order a new DJ meets them.
// Each is the made-up server's answers plus the presses that get the real screens there.
import type { ArrivingSource, FirstRunView, NoteKey, SourceChoice } from '$lib/firstRun';
import { canContinue, NOTE_KEYS } from '$lib/firstRun';
import type { ConnectPhase } from '$lib/stores/musicLibrary.svelte';

/** The frames' page title, so a build can be checked for any of this (verify-cloud-feature). */
export const DEV_MARKER = 'booth-dev-first-run';

export interface Answer { status?: number; body: unknown }

export interface FirstRunState {
  id: string;
  title: string;
  /** What this state is for: which wording it brings out. */
  shows: string;
  view: FirstRunView;
  /** The connect step that's open. */
  screen?: SourceChoice | 'restore';
  /** Still on the opening picture. */
  intro?: boolean;
  /** A release build has no restore link. */
  noRestore?: boolean;
  /** Past the first run: the app itself, open here ("section:item"). */
  nav?: string;
  /** How far connecting iTunes has got. */
  phase?: ConnectPhase;
  /** Answers given instead of the fake server's, by "METHOD /path"; 'never' leaves it hanging. */
  answers?: Record<string, Answer | 'never'>;
  /** Buttons to press in order, by how their wording starts, once the screen is up. */
  press?: string[];
  /** Typed into the token field, then submitted. */
  token?: string;
}

const question: FirstRunView = { step: 'question', releases: 0, tracks: 0, sources: [], canContinue: false, notes: [...NOTE_KEYS] };

const problem = (id: string, title: string, shows: string, body: { problem: string; path?: string; message?: string } | null): FirstRunState => ({
  id: `itunes-${id}`, title: `iTunes: ${title}`, shows, view: question, screen: 'itunes', press: ['Find my iTunes library'],
  answers: { 'POST /api/setup/music': body ? { status: 400, body } : { status: 500, body: {} } },
});
const discogsError = (id: string, title: string, shows: string, status: number, error: string): FirstRunState => ({
  id: `discogs-${id}`, title: `Discogs: ${title}`, shows, view: question, screen: 'discogs', token: 'made-up-token',
  answers: { 'POST /api/setup/discogs': { status, body: { error } } },
});

const from = (kind: SourceChoice, state: ArrivingSource['state'], items = 0, over: Partial<ArrivingSource> = {}): ArrivingSource => ({
  id: kind, kind, name: { itunes: 'iTunes', folder: '~/Music/Downloads', discogs: 'Discogs' }[kind], state, items, problem: null, ...over,
});
const coming = (tracks: number, releases: number, ...sources: ArrivingSource[]): FirstRunView => {
  const v = { tracks, releases, sources };
  return { step: 'coming-in', ...v, canContinue: canContinue(v), notes: [...NOTE_KEYS] };
};
const imported: ConnectPhase = { kind: 'done', trackCount: 12_400, modifiedAt: '2026-12-01T12:00:00.000Z', failed: false, live: true };

const inApp = (id: string, title: string, shows: string, nav: string, note: NoteKey): FirstRunState => ({
  id, title, shows, nav, view: { ...coming(15_270, 1_827, from('itunes', 'done', 12_400), from('discogs', 'done', 312)), step: 'done', notes: [note] },
});

export const FIRST_RUN_STATES: FirstRunState[] = [
  { id: 'intro', title: 'What a source is', shows: 'The first thing a new DJ sees: what “source” means, before being asked for one.', view: question, intro: true },
  { id: 'question', title: 'The question', shows: 'Where to start, in a build without Booth Cloud, as releases are today.', view: question, noRestore: true },
  { id: 'question-restore', title: 'The question, with Booth Cloud', shows: 'A build with Booth Cloud adds a link for someone moving to a new Mac.', view: question },

  { id: 'itunes-before', title: 'iTunes: before connecting', shows: 'What comes in, and why macOS may ask. Nothing has been read yet. Reads the same on a Mac that needs an exported file.', view: question, screen: 'itunes' },
  { id: 'itunes-looking', title: 'iTunes: looking', shows: 'After the click, while the library is read. This is when macOS asks.', view: question, screen: 'itunes', press: ['Find my iTunes library'], answers: { 'POST /api/setup/music': 'never' } },
  problem('no-permission', 'macOS said no', 'Access to the Music folder was denied.', { problem: 'no_permission', path: '~/Music/Music/Library.xml' }),
  problem('missing', 'no library found', 'A Mac where Booth can’t read the Music app itself, and no exported file in the usual place.', { problem: 'missing', path: '~/Music/Music/Library.xml' }),
  problem('unreadable', 'the library can’t be read', 'Reading the Music app took too long or stopped, often because a macOS prompt was left waiting.', { problem: 'unreadable', message: 'The Music library took too long to read. If macOS asked whether Booth may use your music library, allow it and try again.' }),
  problem('not-a-library', 'the wrong file', 'They chose a file that isn’t a library export.', { problem: 'not_a_library', path: '~/Downloads/Playlist.xml' }),
  problem('unreachable', 'something else went wrong', 'Booth didn’t answer, or failed in a way it has no wording for.', null),

  { id: 'folder-before', title: 'Folder: before choosing', shows: 'What Booth does with a folder, and why macOS may ask.', view: question, screen: 'folder' },
  { id: 'folder-choosing', title: 'Folder: choosing', shows: 'While the Mac’s folder chooser is open.', view: question, screen: 'folder', press: ['Add folder'], answers: { 'POST /api/pick-folder': 'never' } },
  { id: 'folder-no-chooser', title: 'Folder: the chooser didn’t open', shows: 'The only time Booth asks for a typed path.', view: question, screen: 'folder', press: ['Add folder'],
    answers: { 'POST /api/pick-folder': { status: 400, body: { error: 'Couldn’t open the folder chooser.' } } } },
  { id: 'folder-refused', title: 'Folder: can’t be read', shows: 'macOS said no, or the folder is gone.', view: question, screen: 'folder', press: ['Add folder'],
    answers: { 'POST /api/folders': { status: 400, body: { error: 'That folder doesn’t exist, or Booth can’t read it.' } } } },
  { id: 'folder-too-broad', title: 'Folder: too broad', shows: 'They picked their home folder or the whole disk.', view: question, screen: 'folder', press: ['Add folder'],
    answers: { 'POST /api/folders': { status: 400, body: { error: 'That’s too broad. Pick the folder your music is in.' } } } },

  { id: 'discogs-before', title: 'Discogs: before connecting', shows: 'What Discogs is for in Booth, then the three steps.', view: question, screen: 'discogs' },
  { id: 'discogs-checking', title: 'Discogs: checking the token', shows: 'Just after pasting.', view: question, screen: 'discogs', token: 'made-up-token', answers: { 'POST /api/setup/discogs': 'never' } },
  discogsError('malformed', 'not a token', 'Something else was on the clipboard.', 400, 'malformed'),
  discogsError('rejected', 'token refused', 'Discogs doesn’t know this token.', 400, 'rejected'),
  discogsError('unreachable', 'offline', 'Discogs can’t be reached.', 502, 'unreachable'),

  { id: 'restore', title: 'Restore from Booth Cloud', shows: 'Where the link leads. The rest of restoring is the same as in Settings.', view: question, screen: 'restore' },

  { id: 'coming-itunes', title: 'Coming in: iTunes', shows: 'Just after iTunes was found. Continue is closed until something is in.', view: coming(0, 0, from('itunes', 'working')), phase: { kind: 'importing', trackCount: 12_400 } },
  { id: 'coming-folder', title: 'Coming in: a folder', shows: 'A folder being read.', view: coming(0, 0, from('folder', 'working')) },
  { id: 'coming-discogs', title: 'Coming in: Discogs', shows: 'A Discogs collection being read.', view: coming(0, 0, from('discogs', 'working')) },
  { id: 'coming-several', title: 'Coming in: several at once', shows: 'All three sources still being read. iTunes and Discogs can’t be added twice; another folder can.', view: coming(0, 0, from('itunes', 'working'), from('folder', 'working'), from('discogs', 'working')), phase: { kind: 'importing', trackCount: 12_400 } },
  { id: 'coming-slow', title: 'Coming in: iTunes still being looked for', shows: 'They connected Discogs while iTunes was taking its time.', view: coming(0, 0, from('discogs', 'working')), phase: { kind: 'checking' } },
  { id: 'coming-mixed', title: 'Coming in: one in, one working', shows: 'Continue is open, and says the rest carries on.', view: coming(2_870, 312, from('folder', 'working'), from('discogs', 'done', 312)) },
  { id: 'coming-done', title: 'Coming in: everything in', shows: 'Nothing left to wait for.', view: coming(3_710, 408, from('folder', 'done', 840), from('discogs', 'done', 312)) },
  { id: 'coming-playlists', title: 'Coming in: the playlist picker', shows: 'Opens by itself once iTunes is in. Continue doesn’t wait for it.', view: coming(12_400, 1_515, from('itunes', 'done', 12_400)), phase: imported },
  { id: 'coming-imported', title: 'Coming in: playlists brought over', shows: 'After pressing Import.', view: coming(12_400, 1_515, from('itunes', 'done', 12_400)), phase: imported, press: ['Import 3 playlists'] },
  { id: 'coming-empty', title: 'Coming in: nothing there', shows: 'A folder with no music, or an empty Discogs collection. Continue still opens.', view: coming(0, 0, from('folder', 'empty')) },
  { id: 'coming-failed', title: 'Coming in: a source failed', shows: 'The small line is whatever the source said. Continue still opens.', view: coming(0, 0, from('discogs', 'failed', 0, { problem: 'Discogs didn’t answer (503).' })) },
  { id: 'coming-unread', title: 'Coming in: iTunes couldn’t be read', shows: 'iTunes failed behind another source’s screen.', view: coming(2_870, 312, from('discogs', 'done', 312)), phase: { kind: 'problem', problem: 'no_permission' } },
  { id: 'coming-offline', title: 'Coming in: the drive is gone', shows: 'A folder on a drive that was unplugged.', view: coming(0, 0, from('folder', 'offline', 0, { name: '/Volumes/Old USB/Music' })) },

  inApp('browse', 'Landing in Browse', 'After Continue: their own music, with one line on what to do with it.', 'library:all', 'browse'),
  inApp('note-gig', 'First visit: a gig', 'A gig they just made.', 'playlist:p2', 'gig'),
  inApp('note-stick', 'First visit: a stick', 'A stick with nothing chosen for it yet.', 'stick:stick1', 'stick'),
  inApp('note-settings', 'First visit: Settings', 'The bottom of the rail.', 'hub:library', 'settings'),
  inApp('note-unvetted', 'First visit: Intake', 'Unvetted. Untagged shows the same note until it’s dismissed on either.', 'library:unvetted', 'intake'),
];

/** Where a state's frame is. The app reads what to open from its own address, so that goes along. */
export function frameAddress(id: string): string {
  const nav = FIRST_RUN_STATES.find((s) => s.id === id)?.nav;
  return `/dev/first-run/frame?state=${id}${nav ? `&nav=${nav}` : ''}`;
}
