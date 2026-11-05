/**
 * One writer at a time over which file each track points at. A local sync
 * reads the file list, awaits a scan, then writes links; a takeover or undo
 * switching links in that gap gets overwritten, and the next sync deletes the
 * tracks (and their stars) it can no longer link. So a local sync holds this
 * from start to finish, and a release's switch and an undo wait for it.
 * Copying files happens outside it: only the switch itself takes turns.
 *
 * On globalThis so a dev reload of this module keeps the same queue.
 */
const g = globalThis as typeof globalThis & { __boothLibraryLock?: { tail: Promise<unknown> } };
const lock = (g.__boothLibraryLock ??= { tail: Promise.resolve() });

export function withLibraryLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = lock.tail.then(fn, fn);
  lock.tail = run.catch(() => {});
  return run;
}
