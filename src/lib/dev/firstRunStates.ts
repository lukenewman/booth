// The first run's states for its gallery (dev only, BOO-205), in the order a new DJ meets them.
// Each is the made-up server's answers plus the presses that get the real screens there.
import type { FirstRunView, SourceChoice } from '$lib/firstRun';
import { NOTE_KEYS } from '$lib/firstRun';

export interface Answer { status?: number; body: unknown }

export interface FirstRunState {
  id: string;
  title: string;
  /** What this state is for: which wording it brings out. */
  shows: string;
  view: FirstRunView;
  /** The connect step that's open. */
  screen?: SourceChoice | 'restore';
  /** A release build has no restore link. */
  noRestore?: boolean;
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

export const FIRST_RUN_STATES: FirstRunState[] = [
  { id: 'question', title: 'The question', shows: 'The first thing a new DJ sees, in a build without Booth Cloud, as releases are today.', view: question, noRestore: true },
  { id: 'question-restore', title: 'The question, with Booth Cloud', shows: 'A build with Booth Cloud adds a link for someone moving to a new Mac.', view: question },

  { id: 'itunes-before', title: 'iTunes: before connecting', shows: 'What comes in, and why macOS may ask. Nothing has been read yet.', view: question, screen: 'itunes' },
  { id: 'itunes-before-export', title: 'iTunes: before connecting, reading an export', shows: 'A Mac where Booth can’t read the Music app itself, so it reads the file Music shares.', view: question, screen: 'itunes',
    answers: { 'GET /api/setup/music': { body: { status: 'not_connected', canChooseFile: true, liveAvailable: false } } } },
  { id: 'itunes-looking', title: 'iTunes: looking', shows: 'After the click, while the library is read. This is when macOS asks.', view: question, screen: 'itunes', press: ['Find my iTunes library'], answers: { 'POST /api/setup/music': 'never' } },
  problem('no-permission', 'macOS said no', 'Access to the Music folder was denied.', { problem: 'no_permission', path: '~/Music/Music/Library.xml' }),
  problem('missing', 'no library found', 'No Music library Booth can read, and no shared file either.', { problem: 'missing', path: '~/Music/Music/Library.xml' }),
  problem('unreadable', 'the library can’t be read', 'Reading the Music app took too long or stopped, often because a macOS prompt was left waiting.', { problem: 'unreadable', message: 'The Music library took too long to read. If macOS asked whether Booth may use your music library, allow it and try again.' }),
  problem('not-a-library', 'the wrong file', 'They chose a file that isn’t a library export.', { problem: 'not_a_library', path: '~/Downloads/Playlist.xml' }),
  problem('unreachable', 'something else went wrong', 'Booth didn’t answer, or failed in a way it has no wording for.', null),

  { id: 'folder-before', title: 'Folder: before choosing', shows: 'What Booth does with a folder, and why macOS may ask.', view: question, screen: 'folder' },
  { id: 'folder-choosing', title: 'Folder: choosing', shows: 'While the Mac’s folder chooser is open.', view: question, screen: 'folder', press: ['Add folder'], answers: { 'POST /api/pick-folder': 'never' } },
  { id: 'folder-typing', title: 'Folder: typing a path', shows: 'The other way to pick one.', view: question, screen: 'folder', press: ['type a path'] },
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
];
