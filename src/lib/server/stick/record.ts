/**
 * The record Booth keeps on a stick (PIONEER/booth/stick.json) of what it
 * wrote there: which library file each stick track came from, where it lives,
 * what analysis it carries, and its row id in the stick's database. A sync is
 * the difference between this and what the stick should hold. A stick is
 * recognised by the id in here, not by its volume name.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Sections, StickCue, StickGrid } from './stickAnalysis';

/**
 * What Booth last wrote into a track's analysis files, read back with the same
 * reader the read-back uses, so a player's change can be told from none.
 */
export interface Wrote {
	cues: StickCue[];
	grid: StickGrid | null;
	/** Hashes of your cue set and grid edit as they stood when these files went out; null where you had none. */
	mine: { cues: string | null; grid: string | null };
	/** Booth's own two lists already disagreed (absent means they agreed), so a stick that disagrees the same way isn't a player's doing. */
	listsDisagree?: boolean;
	/** The section tags Booth wrote into each file; absent in records from before it was kept. */
	sections?: Sections;
}

export interface StickTrack {
	fileId: string;
	/** The track's row id in export.pdb. Never reused while the record lives, so the player's history keeps pointing at the right song. */
	stickTrackId: number;
	usbPath: string;
	/** Bytes of the stick copy; a different size on the stick means a half-finished copy. */
	size: number;
	source: { path: string; size: number; mtimeMs: number };
	converted: 'aiff' | 'mp3' | null;
	analysisKey: string;
	anlz: { folder: string; stem: string };
	artworkId: number;
	/** Facts for the database row, kept so an unchanged track needn't be probed again. */
	sampleRate?: number;
	bitrate?: number;
	tempoCenti?: number;
	dateAdded?: string;
	/** The key in the stick's database; null for none, absent in records from before keys went out (BOO-87). */
	key?: string | null;
	/** Absent in records written before it existed, and for tracks sent without analysis. */
	wrote?: Wrote;
}

export interface StickRecord {
	version: 1;
	stickId: string;
	writtenAt: string;
	/** sha1 of export.pdb as Booth last wrote it; anything else there means rekordbox (or something) rewrote it. */
	pdbSha1: string | null;
	/** contentFingerprint of the database Booth wrote: still equal after a player adds history. */
	contentSha1?: string;
	nextTrackId: number;
	tracks: StickTrack[];
	artwork: { id: number; hash: string }[];
	/**
	 * While a stick's first sync is under way: paths that were free when it started, so what's there after a
	 * sync cut short is Booth's own and can be written over. Gone once a sync completes (BOO-269).
	 */
	claimed?: string[];
}

export const recordPath = (root: string) => join(root, 'PIONEER/booth/stick.json');

export function readRecord(root: string): StickRecord | null {
	try {
		const r = JSON.parse(readFileSync(recordPath(root), 'utf8'));
		return r?.version === 1 && typeof r.stickId === 'string' && Array.isArray(r.tracks) ? (r as StickRecord) : null;
	} catch {
		return null;
	}
}

export function writeRecord(root: string, r: StickRecord): void {
	const path = recordPath(root);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(`${path}.tmp`, JSON.stringify(r));
	renameSync(`${path}.tmp`, path);
}

export function sha1File(path: string): string | null {
	if (!existsSync(path)) return null;
	return createHash('sha1').update(readFileSync(path)).digest('hex');
}
