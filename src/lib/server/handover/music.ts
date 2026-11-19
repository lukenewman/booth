/**
 * Music.app, driven by AppleScript through osascript. Hand-over points each
 * track at Booth's copy with `set location` (tested 2026-11-18: play counts,
 * ratings and playlists stay). Tracks are found by persistent ID, which is
 * the `music` catalog's id for the file. The id and path are passed as
 * arguments, so nothing in a path can change the script.
 */
export interface MusicApp {
  setLocation(persistentId: string, path: string): Promise<void>;
  location(persistentId: string): Promise<string | null>;
}

export class MusicError extends Error {}

type Run = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string; timedOut?: boolean }>;

/**
 * How long one call may take. The first call can raise macOS's permission
 * prompt; an unanswered prompt must not hold the library lock forever. The
 * process is killed, so a late answer can't change Music.app after Booth has
 * moved on.
 */
const TIMEOUT_MS = 90_000;

const SET = [
  'on run argv',
  'tell application "Music"',
  'set t to first track of library playlist 1 whose persistent ID is (item 1 of argv)',
  'set location of t to POSIX file (item 2 of argv)',
  'end tell',
  'end run',
];
const GET = [
  'on run argv',
  'tell application "Music"',
  'set t to first track of library playlist 1 whose persistent ID is (item 1 of argv)',
  'try',
  'return POSIX path of (get location of t)',
  'on error',
  'return ""',
  'end try',
  'end tell',
  'end run',
];

const defaultRun: Run = async (args) => {
  const p = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe', timeout: TIMEOUT_MS, killSignal: 'SIGKILL' });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr, timedOut: p.signalCode === 'SIGKILL' };
};

function explain(stderr: string): string {
  if (stderr.includes('-1743')) return 'Booth isn’t allowed to control the Music app. Allow it in System Settings → Privacy & Security → Automation, then try again.';
  if (stderr.includes('-1728')) return 'The Music app doesn’t have this track any more.';
  if (stderr.includes('-600') || stderr.includes('-10810')) return 'Booth couldn’t reach the Music app. Open it and try again.';
  return `The Music app said: ${stderr.trim() || 'something went wrong'}`;
}

export function osascriptMusic(run: Run = defaultRun): MusicApp {
  const call = async (lines: string[], argv: string[]) => {
    const r = await run(['osascript', ...lines.flatMap((l) => ['-e', l]), ...argv]);
    if (r.timedOut) throw new MusicError('Booth didn’t hear back from the Music app. If macOS asked whether Booth may control Music, allow it and try again.');
    if (r.code !== 0) throw new MusicError(explain(r.stderr));
    return r.stdout;
  };
  return {
    async setLocation(id, path) { await call(SET, [id, path]); },
    async location(id) { const out = (await call(GET, [id])).trim(); return out || null; },
  };
}
