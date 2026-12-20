// The first run's states for its gallery (dev only, BOO-205), in the order a new DJ meets them.
// Each is the made-up server's answers plus the presses that get the real screens there.
import type { ArrivingSource, FirstRunView, NoteKey, SourceChoice } from '$lib/firstRun';
import { canContinue, NOTE_KEYS } from '$lib/firstRun';
import type { ImportState } from '$lib/rekordboxImport';
import type { LoginProblem } from '$lib/server/sources/discogs/login';
import type { ConnectPhase, PlaylistPick } from '$lib/stores/musicLibrary.svelte';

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
  /** iTunes is being read behind this screen. */
  behind?: boolean;
  /** How many of its tracks have been read. */
  reading?: { done: number; total: number };
  /** How far connecting iTunes has got. */
  phase?: ConnectPhase;
  /** How the import from rekordbox stands. */
  rekordbox?: ImportState;
  /** What's happening to the iTunes playlists. */
  pick?: PlaylistPick;
  /** Answers given instead of the fake server's, by "METHOD /path"; 'never' leaves it hanging. */
  answers?: Record<string, Answer | 'never'>;
  /** An option to choose first, by how its wording starts. */
  pickOption?: string;
  /** Buttons to press in order, by how their wording starts, once the screen is up. */
  press?: string[];
}

const question: FirstRunView = { step: 'question', releases: 0, tracks: 0, sources: [], canContinue: false, notes: [...NOTE_KEYS], askUsage: false };

const problem = (id: string, title: string, shows: string, body: { problem: string; path?: string; message?: string } | null): FirstRunState => ({
  id: `itunes-${id}`, title: `iTunes: ${title}`, shows, view: question, screen: 'itunes', press: ['Find my iTunes library'],
  answers: { 'POST /api/setup/music': body ? { status: 400, body } : { status: 500, body: {} } },
});
const discogsProblem = (state: LoginProblem, title: string, shows: string): FirstRunState => ({
  id: `discogs-${state}`, title: `Discogs: ${title}`, shows, view: question, screen: 'discogs', press: ['Log in with Discogs'],
  answers: { 'POST /api/setup/discogs/login': { body: { state } } },
});
const discogsWaiting: Answer = { body: { state: 'waiting', authorizeUrl: 'https://www.discogs.com/' } };

const from = (kind: SourceChoice, state: ArrivingSource['state'], items = 0, over: Partial<ArrivingSource> = {}): ArrivingSource => ({
  id: kind, kind, name: { itunes: 'iTunes', rekordbox: 'rekordbox', folder: '~/Music/Downloads', discogs: 'Discogs' }[kind], state, items, problem: null, ...over,
});
const coming = (tracks: number, releases: number, ...sources: ArrivingSource[]): FirstRunView => {
  const v = { tracks, releases, sources };
  return { step: 'coming-in', ...v, canContinue: canContinue(v), notes: [...NOTE_KEYS], askUsage: false };
};
const imported: Extract<ConnectPhase, { kind: 'done' }> = { kind: 'done', trackCount: 12_400, modifiedAt: '2026-12-01T12:00:00.000Z', failed: false, live: true };

/** rekordbox's screens ask how the import stands, so the answer matches what's shown. */
const rekordbox = (id: string, title: string, shows: string, view: FirstRunView, state: ImportState): FirstRunState => ({
  id: `coming-rekordbox-${id}`, title: `Coming in: rekordbox ${title}`, shows, view, rekordbox: state, answers: { 'GET /api/rekordbox/import': { body: state } },
});
/** An export is connected already, so its step opens on what comes in. */
const rekordboxConnected: Answer = { body: { path: '~/Documents/rekordbox.xml', modifiedAt: null, last: null, suggested: null, canChooseFile: true } };

const reading: Answer = { body: { status: 'not_connected', nudgeDismissed: false, canChooseFile: true, liveAvailable: true, reading: { done: 5_210, total: 12_400 } } };
const importing: ConnectPhase = { kind: 'importing', trackCount: 12_400 };
const ids = ['P1', 'P2', 'P3'];

const inApp = (id: string, title: string, shows: string, nav: string, note?: NoteKey): FirstRunState => ({
  id, title, shows, nav, view: { ...coming(15_270, 1_827, from('itunes', 'done', 12_400), from('discogs', 'done', 312)), step: 'done', notes: note ? [note] : [] },
});

export const FIRST_RUN_STATES: FirstRunState[] = [
  { id: 'intro', title: 'What a source is', shows: 'The first thing a new DJ sees: what “source” means, before being asked for one.', view: question, intro: true },
  { id: 'question', title: 'The question', shows: 'Where to start, in a build without Booth Cloud, as releases are today.', view: question, noRestore: true },
  { id: 'question-restore', title: 'The question, with Booth Cloud', shows: 'A build with Booth Cloud adds a link for someone moving to a new Mac.', view: question },

  { id: 'itunes-before', title: 'iTunes: before connecting', shows: 'What comes in, and why macOS may ask. Nothing has been read yet. Reads the same on a Mac that needs an exported file.', view: question, screen: 'itunes' },
  { id: 'itunes-looking', title: 'iTunes: looking', shows: 'After the click, while the library is read. This is when macOS asks.', view: question, screen: 'itunes', press: ['Find my iTunes library'], answers: { 'POST /api/setup/music': 'never' } },
  { id: 'itunes-reading', title: 'iTunes: reading', shows: 'The same, once tracks are being read.', view: question, screen: 'itunes', press: ['Find my iTunes library'], answers: { 'POST /api/setup/music': 'never', 'GET /api/setup/music': reading } },
  problem('no-permission', 'macOS said no', 'Access to the Music folder was denied.', { problem: 'no_permission', path: '~/Music/Music/Library.xml' }),
  problem('denied', 'macOS said no to the Music app', 'They clicked “Don’t Allow”. Exporting by hand is a button, with its own page.', { problem: 'unreadable', message: 'macOS is probably keeping Booth out of it.' }),
  { ...problem('by-hand', 'exporting by hand', 'After that button.', { problem: 'unreadable', message: 'macOS is probably keeping Booth out of it.' }), press: ['Find my iTunes library', 'Try manual export'] },
  problem('missing', 'no library found', 'A Mac where Booth can’t read the Music app itself, and no exported file in the usual place.', { problem: 'missing', path: '~/Music/Music/Library.xml' }),
  problem('unreadable', 'the library can’t be read', 'Reading the Music app took too long or stopped, often because a macOS prompt was left waiting.', { problem: 'unreadable', message: 'It took too long. If macOS asked whether Booth may use your music library, allow it and try again.' }),
  problem('not-a-library', 'the wrong file', 'They chose a file that isn’t a library export.', { problem: 'not_a_library', path: '~/Downloads/Playlist.xml' }),
  problem('unreachable', 'something else went wrong', 'Booth didn’t answer, or failed in a way it has no wording for.', null),

  { id: 'itunes-playlists', title: 'iTunes: which playlists', shows: 'As soon as the library has been read, while its tracks come in behind.', view: coming(0, 0, from('itunes', 'working')), screen: 'itunes', phase: importing, pick: { kind: 'choosing' } },
  { id: 'itunes-scope', title: 'iTunes: only some playlists', shows: 'They chose only some playlists’ tracks. The library has been read; nothing comes in until they pick (BOO-324).', view: coming(0, 0, from('itunes', 'working')), screen: 'itunes', phase: { kind: 'scoping', trackCount: 12_400, modifiedAt: '2026-12-01T12:00:00.000Z', live: true }, pick: { kind: 'choosing' } },
  { id: 'coming-scope', title: 'Coming in: playlists not picked, only some chosen', shows: 'They left the iTunes step before picking which playlists come in.', view: coming(0, 0, from('itunes', 'working')), phase: { kind: 'scoping', trackCount: 12_400, modifiedAt: '2026-12-01T12:00:00.000Z', live: true }, pick: { kind: 'choosing' } },
  { id: 'itunes-playlists-reading', title: 'iTunes: reading the playlists', shows: 'A moment before that.', view: coming(0, 0, from('itunes', 'working')), screen: 'itunes', phase: importing, pick: { kind: 'choosing' }, answers: { 'GET /api/playlists/import/music': 'never' } },
  { id: 'itunes-playlists-unread', title: 'iTunes: the playlists can’t be read', shows: 'Not now moves on without them.', view: coming(0, 0, from('itunes', 'working')), screen: 'itunes', phase: importing, pick: { kind: 'choosing' },
    answers: { 'GET /api/playlists/import/music': { status: 400, body: { message: 'Booth couldn’t read the Music app’s library. Try again.' } } } },

  { id: 'rekordbox-before', title: 'rekordbox: before choosing', shows: 'How to export the collection, with the standard location offered when a file is there.', view: question, screen: 'rekordbox' },
  { id: 'rekordbox-before-none', title: 'rekordbox: no export yet', shows: 'Nothing in the standard location, so choosing a file is the main button.', view: question, screen: 'rekordbox', answers: { 'GET /api/setup/rekordbox': { body: { path: null, modifiedAt: null, last: null, suggested: null, canChooseFile: true } } } },
  { id: 'rekordbox-missing', title: 'rekordbox: export not found', shows: 'The file was moved between being offered and being chosen.', view: question, screen: 'rekordbox', press: ['Choose file'], answers: { 'POST /api/setup/rekordbox': { status: 400, body: { problem: 'missing' } } } },
  { id: 'rekordbox-not-an-export', title: 'rekordbox: the wrong file', shows: 'They chose some other XML file.', view: question, screen: 'rekordbox', press: ['Choose file'], answers: { 'POST /api/setup/rekordbox': { status: 400, body: { problem: 'not_an_export' } } } },
  { id: 'rekordbox-choices', title: 'rekordbox: what comes in', shows: 'The same choices Settings has, less “No new tracks”. Some files can’t be found.', view: question, screen: 'rekordbox', answers: { 'GET /api/setup/rekordbox': rekordboxConnected } },
  { id: 'rekordbox-playlists', title: 'rekordbox: playlists to bring along', shows: 'With the whole collection: asked before the import starts, so it never waits for an answer.', view: question, screen: 'rekordbox', press: ['Next'], answers: { 'GET /api/setup/rekordbox': rekordboxConnected } },
  { id: 'rekordbox-scope', title: 'rekordbox: only some playlists', shows: 'Their tracks come in, and the playlists themselves.', view: question, screen: 'rekordbox', pickOption: 'Only some playlists', press: ['Next'], answers: { 'GET /api/setup/rekordbox': rekordboxConnected } },

  { id: 'folder-before', title: 'Folder: before choosing', shows: 'What Booth does with a folder, and why macOS may ask.', view: question, screen: 'folder' },
  { id: 'folder-choosing', title: 'Folder: choosing', shows: 'While the Mac’s folder chooser is open.', view: question, screen: 'folder', press: ['Add folder'], answers: { 'POST /api/pick-folder': 'never' } },
  { id: 'folder-no-chooser', title: 'Folder: the chooser didn’t open', shows: 'The only time Booth asks for a typed path.', view: question, screen: 'folder', press: ['Add folder'],
    answers: { 'POST /api/pick-folder': { status: 400, body: { error: 'Couldn’t open the folder chooser.' } } } },
  { id: 'folder-refused', title: 'Folder: can’t be read', shows: 'macOS said no, or the folder is gone.', view: question, screen: 'folder', press: ['Add folder'],
    answers: { 'POST /api/folders': { status: 400, body: { error: 'That folder doesn’t exist, or Booth can’t read it.' } } } },
  { id: 'folder-too-broad', title: 'Folder: too broad', shows: 'They picked their home folder or the whole disk.', view: question, screen: 'folder', press: ['Add folder'],
    answers: { 'POST /api/folders': { status: 400, body: { error: 'That’s too broad. Pick the folder your music is in.' } } } },

  { id: 'discogs-before', title: 'Discogs: before connecting', shows: 'What Discogs is for in Booth, and the one button.', view: question, screen: 'discogs' },
  { id: 'discogs-waiting', title: 'Discogs: waiting', shows: 'While they approve Booth in their browser.', view: question, screen: 'discogs', answers: { 'GET /api/setup/discogs/login': discogsWaiting } },
  discogsProblem('refused', 'refused', 'They pressed the wrong button on Discogs, or changed their mind.'),
  discogsProblem('expired', 'took too long', 'The approval page was left for 15 minutes.'),
  discogsProblem('unreachable', 'offline', 'Discogs can’t be reached.'),
  discogsProblem('failed', 'failed', 'Discogs answered, but not with a login.'),
  // The first run's own answer never comes, or the step would close at once.
  { id: 'discogs-connected', title: 'Discogs: connected', shows: 'A moment, before the step closes by itself.', view: question, screen: 'discogs', press: ['Log in with Discogs'],
    answers: { 'POST /api/setup/discogs/login': discogsWaiting, 'GET /api/setup/discogs/login': { body: { state: 'connected', username: 'example_dj' } }, 'GET /api/first-run': 'never' } },

  { id: 'restore', title: 'Restore from Booth Cloud', shows: 'Where the link leads. The rest of restoring is the same as in Settings.', view: question, screen: 'restore' },

  { id: 'coming-itunes', title: 'Coming in: iTunes', shows: 'Just after iTunes was found. Continue is closed until something is in.', view: coming(0, 0, from('itunes', 'working')), phase: { kind: 'importing', trackCount: 12_400 } },
  rekordbox('importing', 'importing', 'The step the import is on.', coming(0, 0, from('rekordbox', 'working')), { phase: 'tracks', newTracks: 4_310 }),
  rekordbox('done', 'in', 'With its playlists.', coming(4_310, 902, from('rekordbox', 'done', 4_310)), { phase: 'done', newTracks: 4_310, missingFiles: 0, left: 0, playlists: { playlists: 3, folders: 1, tracks: 156, missing: 0, duplicates: 0 } }),
  rekordbox('missing', 'in, with missing files', 'Some of its files couldn’t be found.', coming(4_310, 902, from('rekordbox', 'done', 4_310)), { phase: 'done', newTracks: 4_310, missingFiles: 45, left: 0, playlists: null }),
  rekordbox('empty', 'with nothing found', 'Every file is on a drive that isn’t plugged in. rekordbox can be picked again.', coming(0, 0, from('rekordbox', 'empty')), { phase: 'done', newTracks: 0, missingFiles: 45, left: 0, playlists: null }),
  rekordbox('interrupted', 'cut short', 'Booth was quit during the import. Try again finishes it with the same choices.', coming(1_200, 260, from('rekordbox', 'failed', 1_200, { problem: 'The import didn’t finish.' })), { phase: 'failed', step: 'interrupted', message: null }),
  { id: 'coming-folder', title: 'Coming in: a folder', shows: 'A folder being read.', view: coming(0, 0, from('folder', 'working')) },
  { id: 'coming-discogs', title: 'Coming in: Discogs', shows: 'A Discogs collection being read.', view: coming(0, 0, from('discogs', 'working')) },
  { id: 'coming-several', title: 'Coming in: several at once', shows: 'iTunes, a folder and Discogs still being read. iTunes and Discogs can’t be added twice; another folder can.', view: coming(0, 0, from('itunes', 'working'), from('folder', 'working'), from('discogs', 'working')), phase: { kind: 'importing', trackCount: 12_400 } },
  { id: 'coming-slow', title: 'Coming in: iTunes still being looked for', shows: 'They connected Discogs while iTunes was taking its time.', view: coming(0, 0, from('discogs', 'working')), phase: { kind: 'checking' } },
  { id: 'coming-behind', title: 'Coming in: only iTunes, still being read', shows: 'They pressed “Connect something else while this runs”, or quit partway and opened Booth again.', view: question, behind: true, phase: { kind: 'checking' }, reading: { done: 5_210, total: 12_400 } },
  { id: 'coming-choose', title: 'Coming in: playlists not picked yet', shows: 'iTunes was read while they were connecting Discogs, so nobody has asked about playlists yet.', view: coming(0, 0, from('itunes', 'working'), from('discogs', 'working')), phase: importing, pick: { kind: 'choosing' } },
  { id: 'coming-mixed', title: 'Coming in: one in, one working', shows: 'Continue is open, and says the rest carries on.', view: coming(2_870, 312, from('folder', 'working'), from('discogs', 'done', 312)) },
  { id: 'coming-done', title: 'Coming in: everything in', shows: 'Nothing left to wait for.', view: coming(3_710, 408, from('folder', 'done', 840), from('discogs', 'done', 312)) },
  { id: 'coming-playlists', title: 'Coming in: playlists picked', shows: 'They wait for the tracks, so none come in half empty.', view: coming(0, 0, from('itunes', 'working')), phase: importing, pick: { kind: 'waiting', ids } },
  { id: 'coming-importing', title: 'Coming in: playlists importing', shows: 'The tracks are in; the playlists follow by themselves.', view: coming(12_400, 1_515, from('itunes', 'done', 12_400)), phase: imported, pick: { kind: 'importing', ids } },
  { id: 'coming-imported', title: 'Coming in: playlists brought over', shows: 'With a few tracks Booth doesn’t have.', view: coming(12_400, 1_515, from('itunes', 'done', 12_400)), phase: imported, pick: { kind: 'done', summary: { playlists: 3, folders: 1, tracks: 153, missing: 3, duplicates: 0 } } },
  { id: 'coming-playlists-failed', title: 'Coming in: playlists didn’t come over', shows: 'The tracks are in, but importing the playlists went wrong.', view: coming(12_400, 1_515, from('itunes', 'done', 12_400)), phase: imported, pick: { kind: 'problem', ids, message: 'Booth didn’t answer.' } },
  { id: 'coming-playlists-kept', title: 'Coming in: iTunes failed with playlists picked', shows: 'The pick is kept, and goes ahead once Try again works.', view: coming(0, 0, from('itunes', 'failed', 0, { problem: 'The library file couldn’t be read.' })), phase: { ...imported, failed: true }, pick: { kind: 'waiting', ids } },
  { id: 'coming-empty', title: 'Coming in: nothing there', shows: 'A folder with no music, or an empty Discogs collection. Continue still opens.', view: coming(0, 0, from('folder', 'empty')) },
  { id: 'coming-failed', title: 'Coming in: a source failed', shows: 'The small line is whatever the source said. Continue still opens.', view: coming(0, 0, from('discogs', 'failed', 0, { problem: 'Discogs didn’t answer (503).' })) },
  { id: 'coming-unread', title: 'Coming in: iTunes couldn’t be read', shows: 'iTunes failed behind another source’s screen.', view: coming(2_870, 312, from('discogs', 'done', 312)), phase: { kind: 'problem', problem: 'no_permission' } },
  { id: 'coming-offline', title: 'Coming in: the drive is gone', shows: 'A folder on a drive that was unplugged.', view: coming(0, 0, from('folder', 'offline', 0, { name: '/Volumes/Old USB/Music' })) },
  { id: 'coming-usage', title: 'Coming in: the question', shows: 'Whether to share usage numbers, asked once. Continue works without an answer, which counts as no (BOO-243).', view: { ...coming(3_710, 408, from('folder', 'done', 840), from('discogs', 'done', 312)), askUsage: true } },
  { id: 'coming-usage-answered', title: 'Coming in: answered', shows: 'What’s left of the question after a yes.', view: { ...coming(3_710, 408, from('folder', 'done', 840), from('discogs', 'done', 312)), askUsage: true }, press: ['Yes'] },

  inApp('browse', 'Landing in Browse', 'After Continue: their own music.', 'library:all'),
  inApp('note-gig', 'First visit: a gig', 'A gig they just made.', 'playlist:p2', 'gig'),
  inApp('note-stick', 'First visit: a stick', 'A stick with nothing chosen for it yet.', 'stick:stick1', 'stick'),
  inApp('note-settings', 'First visit: Settings', 'The bottom of the rail.', 'hub:library', 'settings'),
  inApp('note-unvetted', 'First visit: Intake', 'Unvetted, where new releases wait.', 'library:unvetted', 'intake'),
];

/** Where a state's frame is. The app reads what to open from its own address, so that goes along. */
export function frameAddress(id: string): string {
  const nav = FIRST_RUN_STATES.find((s) => s.id === id)?.nav;
  return `/dev/first-run/frame?state=${id}${nav ? `&nav=${nav}` : ''}`;
}
