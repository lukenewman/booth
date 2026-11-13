import { existsSync } from 'node:fs';

/**
 * Moves files to the macOS Trash, where the user can put them back. Uses the
 * system `trash` tool (macOS 15+), else asks Finder. Returns the paths that
 * couldn't be moved.
 */
export async function moveToTrash(paths: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const path of paths) {
    if (!existsSync(path)) continue; // already gone: nothing to do
    const cmd = existsSync('/usr/bin/trash')
      ? ['/usr/bin/trash', path]
      : ['osascript', '-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', '-e', 'end run', path];
    const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' });
    if ((await proc.exited) !== 0 || existsSync(path)) failed.push(path);
  }
  return failed;
}
