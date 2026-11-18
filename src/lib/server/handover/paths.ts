import { statSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';

/**
 * Where hand-over keeps the originals: a folder next to Booth's, never inside
 * it (rekordbox's relocate searches Booth's folder and could match an
 * original), on the same disk so a move is a rename.
 */
export function keptRootFor(boothRoot: string): string {
  return join(dirname(boothRoot.replace(/\/+$/, '')), 'Booth Kept Originals');
}

/** The original's place in the kept folder: the copy's folders, the original's own file name, numbered if taken. */
export function keptPathFor(originalPath: string, copyPath: string, boothRoot: string, keptRoot: string, taken: (p: string) => boolean): string {
  const dir = join(keptRoot, dirname(relative(boothRoot, copyPath)));
  const name = basename(originalPath);
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = join(dir, name);
  for (let n = 2; taken(candidate); n++) candidate = join(dir, `${stem} (${n})${ext}`);
  return candidate;
}

/** Are two existing paths on the same disk (so a rename moves without copying)? */
export function sameDisk(a: string, b: string): boolean {
  return statSync(a).dev === statSync(b).dev;
}
