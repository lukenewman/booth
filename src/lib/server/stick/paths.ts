/**
 * Where audio goes on a stick: /Contents/<artist>/<album>/<file>, as rekordbox
 * lays it out, with names FAT32 and exFAT can hold. A track keeps its path from
 * one sync to the next (the record remembers it), because players find a
 * track's analysis by hashing that path.
 */
import { extname } from 'node:path';

/** A path segment FAT32 and exFAT accept: no control or reserved characters, no trailing dot or space, capped. */
export function safeSegment(s: string, max = 80): string {
	let out = s.normalize('NFC').replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').trim();
	if (out.length > max) {
		out = out.slice(0, max);
		if (/[\ud800-\udbff]$/.test(out)) out = out.slice(0, -1);
	}
	out = out.replace(/[. ]+$/, '');
	return out.replace(/^[._ ]+$/, '') || 'Unknown';
}

/** A unique stick path for a track (case-insensitively, as FAT compares names). Adds it to `taken`. */
export function stickPathFor(t: { artist: string; album: string | null; fileName: string }, taken: Set<string>): string {
	const ext = extname(t.fileName);
	const stem = safeSegment(t.fileName.slice(0, t.fileName.length - ext.length), 100);
	let dir = `/Contents/${safeSegment(t.artist)}/${safeSegment(t.album ?? 'Unknown Album')}`;
	// FAT folds case: a folder already spelled another way is the same folder, so use that spelling.
	const existing = [...taken].find((p) => p.slice(0, p.lastIndexOf('/')).toLowerCase() === dir.toLowerCase());
	if (existing) dir = existing.slice(0, existing.lastIndexOf('/'));
	const lower = new Set([...taken].map((p) => p.toLowerCase()));
	let path = `${dir}/${stem}${ext}`;
	for (let n = 2; lower.has(path.toLowerCase()); n++) path = `${dir}/${stem} (${n})${ext}`;
	taken.add(path);
	return path;
}
