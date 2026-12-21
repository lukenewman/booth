/**
 * A sync planned as the difference between the record on the stick and what it
 * should hold. Pure: the engine passes in how to read the file system. Kept
 * tracks keep their stick path and track id (players find analysis by path, and
 * the player's history refers to track ids).
 */
import { basename, extname } from 'node:path';
import type { DesiredState, DesiredTrack } from './desired';
import { stickPathFor } from './paths';
import type { StickRecord, StickTrack } from './record';

export interface PlannedTrack {
	fileId: string;
	desired: DesiredTrack;
	usbPath: string;
	stickTrackId: number;
	convert: 'aiff' | 'mp3' | null;
	analysisKey: string;
	/** Bytes the stick copy will take (estimated for conversions). */
	bytes: number;
}

export interface SyncPlan {
	/** New, source changed, or the stick copy is the wrong size (a half-finished copy). */
	copy: PlannedTrack[];
	/** Audio is fine; the analysis it should carry changed. */
	reanalyse: PlannedTrack[];
	keep: PlannedTrack[];
	/** In the record, no longer wanted. */
	remove: StickTrack[];
	bytesToCopy: number;
	bytesFreed: number;
	conversions: number;
	/** The record's next track id after this plan. */
	nextTrackId: number;
}

/** Formats every Pioneer USB player plays are copied as they are; lossless others become AIFF, the rest MP3. */
export function conversionFor(path: string, codec: string | null): 'aiff' | 'mp3' | null {
	const ext = extname(path).toLowerCase();
	if (ext === '.mp3' || ext === '.wav' || ext === '.aif' || ext === '.aiff') return null;
	if (ext === '.m4a' || ext === '.mp4' || ext === '.aac') return codec === 'alac' ? 'aiff' : codec === 'aac' || codec === null ? null : 'mp3';
	if (ext === '.flac' || codec === 'flac' || codec === 'alac' || codec?.startsWith('pcm_')) return 'aiff';
	return 'mp3';
}

/** A library file's name on the stick, before any numbering. */
export const stickName = (path: string, convert: 'aiff' | 'mp3' | null) => {
	const name = basename(path);
	if (!convert) return name;
	return `${name.slice(0, name.length - extname(name).length)}.${convert === 'aiff' ? 'aif' : 'mp3'}`;
};

/** Size of a converted copy: 16-bit stereo 44.1 kHz for AIFF, 320 kbps for MP3. */
const estimate = (t: DesiredTrack, convert: 'aiff' | 'mp3', sourceSize: number) => {
	const s = (t.durationMs ?? 0) / 1000;
	if (!s) return sourceSize * (convert === 'aiff' ? 2 : 1);
	return Math.ceil(convert === 'aiff' ? s * 44100 * 4 : s * 40000);
};

export function planSync(
	record: StickRecord | null,
	desired: DesiredState,
	opts: {
		analysisKeyFor: (fileId: string) => string;
		codecOf: (path: string) => string | null;
		stickSize: (usbPath: string) => number | null;
		sourceStat: (path: string) => { size: number; mtimeMs: number };
	},
): SyncPlan {
	const byFile = new Map((record?.tracks ?? []).map((t) => [t.fileId, t]));
	const taken = new Set((record?.tracks ?? []).map((t) => t.usbPath));
	let nextTrackId = Math.max(record?.nextTrackId ?? 1, ...(record?.tracks ?? []).map((t) => t.stickTrackId + 1));
	const plan: SyncPlan = { copy: [], reanalyse: [], keep: [], remove: [], bytesToCopy: 0, bytesFreed: 0, conversions: 0, nextTrackId };

	for (const d of desired.tracks.values()) {
		const was = byFile.get(d.fileId);
		const src = opts.sourceStat(d.path);
		const analysisKey = opts.analysisKeyFor(d.fileId);
		if (was) {
			// Within a millisecond is the same time: records written under Bun before 1.4 lack the fraction it rounds by.
			const sourceChanged = was.source.path !== d.path || was.source.size !== src.size || Math.abs(was.source.mtimeMs - src.mtimeMs) > 1;
			const p: PlannedTrack = { fileId: d.fileId, desired: d, usbPath: was.usbPath, stickTrackId: was.stickTrackId, convert: was.converted, analysisKey, bytes: was.size };
			if (sourceChanged || opts.stickSize(was.usbPath) !== was.size) {
				p.bytes = was.converted ? estimate(d, was.converted, src.size) : src.size;
				plan.copy.push(p);
				plan.bytesToCopy += p.bytes;
				if (p.convert) plan.conversions++;
			} else if (was.analysisKey !== analysisKey) plan.reanalyse.push(p);
			else plan.keep.push(p);
			continue;
		}
		const convert = conversionFor(d.path, opts.codecOf(d.path));
		const usbPath = stickPathFor({ artist: d.artist, album: d.album, fileName: stickName(d.path, convert) }, taken);
		const bytes = convert ? estimate(d, convert, src.size) : src.size;
		plan.copy.push({ fileId: d.fileId, desired: d, usbPath, stickTrackId: nextTrackId++, convert, analysisKey, bytes });
		plan.bytesToCopy += bytes;
		if (convert) plan.conversions++;
	}
	for (const t of record?.tracks ?? []) {
		if (desired.tracks.has(t.fileId)) continue;
		plan.remove.push(t);
		plan.bytesFreed += t.size;
	}
	plan.nextTrackId = nextTrackId;
	return plan;
}
