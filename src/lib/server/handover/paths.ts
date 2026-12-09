import { linkSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';

/**
 * Where hand-over keeps the originals: a folder next to Booth's, never inside
 * it (rekordbox's relocate searches Booth's folder and could match an
 * original), on the same disk so a move is a rename.
 */
export function keptRootFor(boothRoot: string): string {
  const root = boothRoot.replace(/\/+$/, '');
  const parent = dirname(root);
  // Booth's folder sits inside a folder named Booth: keep originals beside it in there.
  if (basename(parent) === 'Booth') return join(parent, 'Kept Originals');
  return join(parent, 'Booth Kept Originals');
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

/** How the Mac's disk compares names: letter case and Unicode spelling don't count. */
export const sameNameKey = (p: string) => p.normalize('NFC').toLowerCase();

/**
 * Move a file without ever replacing one at the destination: a hard link
 * fails if the name is taken, where a rename would silently overwrite it.
 * Same disk only, which hand-over already requires.
 */
export function moveNoClobber(from: string, to: string): void {
  linkSync(from, to);
  unlinkSync(from);
}
