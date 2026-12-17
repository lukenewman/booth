/**
 * Syncing a stick. In this order, so a stick pulled at any moment still works:
 *  1. checks (rekordbox not running, writable, takeover), then the read-back:
 *     what players changed on a Booth stick comes home as your edits; tracks
 *     changed on both sides wait for a choice (`choose`), and what's left
 *     unsettled is held exactly as it is (BOO-212);
 *     then which songs already on the stick can be reused (Booth's own
 *     copies, and those in old playlist folders to clear, `oldFolders`), and
 *     a path for each new one that isn't taken by a file of yours (BOO-330);
 *     then space and file sizes;
 *  2. move reusable songs into place, then copy new and changed audio (each
 *     through a .part file);
 *  3. write analysis files where players look for them;
 *  4. rebuild the database with the player's history carried over, written
 *     beside the old one and swapped in last, after checking rekordbox again;
 *  5. remove what's no longer wanted;
 *  6. update Booth's record of what's on the stick;
 *  7. clear the old playlist folders, last, so a stick pulled meanwhile is
 *     already a finished Booth stick.
 * Until step 4's swap the player sees the previous set. Only files the record
 * names are ever removed, with two exceptions, each only when asked for:
 * rekordbox's old files after a takeover (rekordboxLeftovers.ts), and songs in
 * old playlist folders whose audio is safe elsewhere (oldFolders.ts, BOO-269).
 */
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { ulid } from 'ulid';
import { anlzFolder, indexLocalAnalysis, type LocalAnalysis } from '../cdj/anlz';
import { artworkPath, thumbnailsFor } from '../cdj/artwork';
import {
	EXPORT_EXT_TABLES, FileType, STATIC_ROWS, Table, albumRow, artistRow, artworkRow, buildDatabase, hex, keyRow,
	playlistEntryRow, playlistTreeRow, rawRow, trackRow, type RowBuilder, type TrackRow,
} from '../cdj/pdb';
import { contentFingerprint, historyEntryRow, readHistory } from '../cdj/pdbRead';
import { rekordboxGridTracks } from '../grid/rekordboxChoice';
import { tracksPlaying } from '../grid/edits';
import { resolveKeyForTracks } from '../library/musicalKey';
import { playerVersion, saveBroughtBack, type BroughtBack } from './bringBack';
import { readBack, type HoldReason, type ReadBack } from './readback';
import type { StickCue, StickGrid } from './stickAnalysis';
import { desiredState, type DesiredNode, type DesiredState, type StickSelection } from './desired';
import { clearOldFolders, findReusable, moveIntoPlace, type Reuse } from './oldFolders';
import { planSync, type PlannedTrack } from './plan';
import { readRecord, sha1File, writeRecord, type StickRecord, type StickTrack, type Wrote } from './record';
import { countLeftovers, findLeftovers, removeLeftovers } from './rekordboxLeftovers';
import { analysisFiles, analysisKeyFor, copyAudio } from './trackFiles';
import { wroteFrom, wroteNow, yourEdits } from './wrote';
import { ffprobePath } from '../ffmpeg';

export type SyncProblem =
	| { kind: 'rekordbox-running' }
	| { kind: 'not-writable' }
	/** canClearFolders: the stick has old playlist folders Booth could clear, and wasn't asked to. */
	| { kind: 'no-space'; needed: number; free: number; canClearFolders?: boolean }
	| { kind: 'too-big'; files: string[] }
	| { kind: 'takeover-needed'; reason: 'rekordbox-export' | 'rekordbox-changed' }
	| { kind: 'cancelled'; copied: number };

export interface SyncProgress {
	/** 'reusing': reading songs already on the stick, then (with `current` set) moving them into place. */
	phase: 'checking' | 'reusing' | 'copying' | 'analysis' | 'artwork' | 'database' | 'cleaning' | 'done';
	done: number;
	total: number;
	current?: string;
	/** While copying: bytes of audio copied so far and in all, for a bar that moves within a track. */
	bytesDone?: number;
	bytesTotal?: number;
}

export interface SyncResult {
	ok: true;
	stickId: string;
	/** Copied or converted from the library; songs already on the stick are counted in `reused`. */
	copied: number;
	reused: number;
	reanalysed: number;
	removed: number;
	kept: number;
	conversions: number;
	skipped: DesiredState['skipped'];
	failed: { label: string; reason: string }[];
	playlistKeys: Record<string, string>;
	/** rekordbox's old tracks removed after a takeover (clearRekordbox). */
	rekordboxRemoved: number;
	/** Songs left in the old playlist folders, as paths on the stick: not in the library, or unreadable. */
	leftInOldFolders: string[];
	/** What the read-back brought home from the players, and what it left alone (BOO-212). */
	fromPlayers: FromPlayers;
}

type Named = { trackId: string; label: string };
export interface FromPlayers {
	cues: Named[];
	/** Grids nudged on a player (a pin of an un-nudged grid isn't counted). */
	grids: Named[];
	notPinned: Named[];
	held: (Named & { reason: HoldReason })[];
	unreadable: { label: string; reason: ReadBack['unreadable'][number]['reason'] }[];
}

export interface SyncOptions {
	confirmTakeover?: boolean;
	/** With a confirmed takeover: also delete the audio and analysis rekordbox's export left. */
	clearRekordbox?: boolean;
	/**
	 * Playlist folders that were on the stick before Booth, and the playlist each matches: for playlists going on
	 * the stick, their songs are moved into place rather than copied, and the folders cleared. Absent: left alone.
	 */
	oldFolders?: { path: string; playlistId: string }[];
	onProgress?: (p: SyncProgress) => void;
	signal?: AbortSignal;
	rekordboxRunning?: () => boolean;
	freeBytes?: (root: string) => number;
	/** Tracks whose managed copies need their tags rewritten after a bring-back. */
	onEdited?: (trackIds: string[]) => void;
	/**
	 * Tracks changed on the player and in Booth (or that Booth can't judge): which version each keeps, keyed by fileId.
	 * Awaited before anything is saved or written; null stops the sync. Without it, or for a row left without a pick, the track is held.
	 */
	choose?: (rows: ChoiceRow[]) => Promise<Record<string, ChoicePick> | null>;
}

export interface ChoiceVersion {
	cues: StickCue[];
	grid: StickGrid | null;
}
export interface ChoiceRow {
	fileId: string;
	trackId: string;
	label: string;
	reason: 'both' | 'unknown';
	/** What Booth would write now, on the stick's clock; null when Booth can't build it. */
	booth: ChoiceVersion | null;
	/** The stick's version, with what the player can't show put back. */
	player: ChoiceVersion;
}
export type ChoicePick = 'booth' | 'player';

const FAT_MAX = 4 * 1024 ** 3 - 1;
/** Room kept free beyond the audio: analysis files, artwork and the database. */
const MARGIN = 20 * 1024 ** 2;

export function rekordboxIsRunning(): boolean {
	return Bun.spawnSync(['pgrep', '-x', 'rekordbox']).exitCode === 0;
}

function freeBytesOf(root: string): number {
	const s = statfsSync(root);
	return Number(s.bavail) * Number(s.bsize);
}

/** The file system holding `root`, from mount(8): 'msdos' for FAT, 'exfat', 'apfs', … */
function fsTypeOf(root: string): string | null {
	const out = Bun.spawnSync(['mount']).stdout.toString();
	let best: { point: string; type: string } | null = null;
	for (const line of out.split('\n')) {
		const m = line.match(/ on (.+) \(([^,)]+)/);
		if (m && (root === m[1] || root.startsWith(m[1].endsWith('/') ? m[1] : `${m[1]}/`)) && (!best || m[1].length > best.point.length)) best = { point: m[1], type: m[2] };
	}
	return best?.type ?? null;
}

const probe = (path: string) => {
	const out = Bun.spawnSync([ffprobePath(), '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,bit_rate:format=bit_rate', '-of', 'json', path]).stdout.toString();
	try {
		const j = JSON.parse(out);
		const s = j.streams?.[0] ?? {};
		return { codec: (s.codec_name as string) ?? null, sampleRate: Number(s.sample_rate) || 44100, bitrate: Math.round((Number(s.bit_rate) || Number(j.format?.bit_rate) || 0) / 1000) };
	} catch {
		return { codec: null, sampleRate: 44100, bitrate: 0 };
	}
};

/** Codec per source file, kept across previews (the stick page refreshes every few seconds). */
const codecCache = new Map<string, { mtimeMs: number; codec: string | null }>();
function codecOf(path: string): string | null {
	if (/\.(mp3|wav|aiff?)$/i.test(path)) return null;
	let mtimeMs = 0;
	try {
		mtimeMs = statSync(path).mtimeMs;
	} catch {
		return null;
	}
	const hit = codecCache.get(path);
	if (hit && hit.mtimeMs === mtimeMs) return hit.codec;
	const codec = probe(path).codec;
	codecCache.set(path, { mtimeMs, codec });
	return codec;
}

const fileTypeOf = (usbPath: string) => {
	const ext = extname(usbPath).toLowerCase().slice(1);
	return (FileType as Record<string, number>)[ext === 'aif' ? 'aiff' : ext] ?? 0;
};

/** Writing analysis and removing files is synchronous: let the server answer progress checks between tracks. */
const yieldToServer = () => new Promise<void>((r) => setTimeout(r, 0));

const writeAtomic = (path: string, bytes: Uint8Array) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(`${path}.tmp`, bytes);
	renameSync(`${path}.tmp`, path);
};

function removeEmptyDirs(root: string, from: string) {
	for (let d = from; d.startsWith(join(root, 'Contents')) && d !== join(root, 'Contents'); d = dirname(d)) {
		try {
			if (readdirSync(d).length) break;
			rmdirSync(d);
		} catch {
			break;
		}
	}
}

interface Prepared {
	desired: DesiredState;
	plan: ReturnType<typeof planSync>;
	rbIndex: Map<string, LocalAnalysis[]>;
	free: number;
	fsType: string | null;
}

/** rekordbox's local analysis is only read when its grid is in use for at least one of these tracks. */
const rekordboxIndexFor = (db: Database, trackIds: string[]): Map<string, LocalAnalysis[]> =>
	rekordboxGridTracks(db, [...new Set(trackIds)]).size ? indexLocalAnalysis() : new Map();

/** What should be on the stick and how to get there, without writing anything. */
function prepare(
	db: Database,
	root: string,
	sel: StickSelection,
	record: StickRecord | null,
	freeBytes: (root: string) => number,
	given: { desired?: DesiredState; rbIndex?: Map<string, LocalAnalysis[]> } = {},
): Prepared {
	const desired = given.desired ?? desiredState(db, sel);
	const rbIndex = given.rbIndex ?? rekordboxIndexFor(db, [...desired.tracks.values()].map((d) => d.trackId));
	const plan = planSync(record, desired, {
		analysisKeyFor: (fileId) => {
			const d = desired.tracks.get(fileId)!;
			return analysisKeyFor(db, fileId, d.trackId, d.path, d.durationMs, rbIndex);
		},
		codecOf,
		stickSize: (usbPath) => {
			try {
				return statSync(join(root, usbPath)).size;
			} catch {
				return null;
			}
		},
		sourceStat: (path) => {
			const s = statSync(path);
			return { size: s.size, mtimeMs: Math.round(s.mtimeMs) };
		},
	});
	const free = freeBytes(root);
	return { desired, plan, rbIndex, free, fsType: fsTypeOf(root) };
}

/** The key each track shows in Booth, by file id (BOO-87). */
function keysFor(db: Database, desired: DesiredState): Map<string, string> {
	const byTrack = resolveKeyForTracks(db, [...desired.tracks.values()].map((d) => d.trackId));
	return new Map([...desired.tracks.values()].flatMap((d) => {
		const k = byTrack.get(d.trackId);
		return k ? [[d.fileId, k.key] as const] : [];
	}));
}

const trackLabel = (db: Database, trackId: string): string => {
	const r = db.prepare(`SELECT t.title, a.name AS artist FROM track t JOIN artist a ON a.id = t.artist_id WHERE t.id = ?`).get(trackId) as { title: string; artist: string } | null;
	return r ? `${r.artist} — ${r.title}` : trackId;
};

/** True when the stick's database was written by something other than Booth (or the player adding history). */
export function rewrittenElsewhere(pdbPath: string, record: StickRecord | null): false | 'rekordbox-export' | 'rekordbox-changed' {
	const sha = sha1File(pdbPath);
	if (!sha) return false;
	// No record, or one set up but never synced: the export isn't Booth's.
	if (!record || !record.pdbSha1) return 'rekordbox-export';
	if (record.pdbSha1 === sha || record.contentSha1 === contentFingerprint(readFileSync(pdbPath))) return false;
	return 'rekordbox-changed';
}

export interface SyncPreview {
	add: number;
	remove: number;
	recopy: number;
	reanalyse: number;
	/** Tracks otherwise up to date whose key on the stick isn't the one Booth shows now. */
	rekey: number;
	conversions: number;
	bytesToCopy: number;
	bytesFreed: number;
	skipped: DesiredState['skipped'];
	/** Ticked playlists going on empty right now. */
	empty: string[];
	tracks: number;
	freeBytes: number;
	totalBytes: number;
	boothBytes: number;
	needsTakeover: false | 'rekordbox-export' | 'rekordbox-changed';
	rekordboxRunning: boolean;
	tooBig: string[];
	/** On a stick needing a takeover: what rekordbox's export left that Booth won't reuse. */
	rekordboxLeftovers: { tracks: number; bytes: number } | null;
	/** The library files the stick should hold. */
	fileIds: string[];
}

/** The next sync, previewed: nothing is written. */
export function previewSync(db: Database, root: string, sel: StickSelection, opts: Pick<SyncOptions, 'rekordboxRunning' | 'freeBytes'> = {}): SyncPreview {
	const record = readRecord(root);
	const { desired, plan, free, fsType } = prepare(db, root, sel, record, opts.freeBytes ?? freeBytesOf);
	const keys = keysFor(db, desired);
	const keyOnStick = new Map((record?.tracks ?? []).map((t) => [t.fileId, t.key ?? null]));
	const known = new Set((record?.tracks ?? []).map((t) => t.fileId));
	let total = 0;
	try {
		const s = statfsSync(root);
		total = Number(s.blocks) * Number(s.bsize);
	} catch {
		// Unknown size: the bar shows what it can.
	}
	const pdbPath = join(root, 'PIONEER/rekordbox/export.pdb');
	const needsTakeover = rewrittenElsewhere(pdbPath, record);
	return {
		add: plan.copy.filter((p) => !known.has(p.fileId)).length,
		recopy: plan.copy.filter((p) => known.has(p.fileId)).length,
		remove: plan.remove.length,
		reanalyse: plan.reanalyse.length,
		rekey: plan.keep.filter((p) => (keys.get(p.fileId) ?? null) !== keyOnStick.get(p.fileId)).length,
		conversions: plan.conversions,
		bytesToCopy: plan.bytesToCopy,
		bytesFreed: plan.bytesFreed,
		skipped: desired.skipped,
		empty: desired.empty,
		tracks: desired.tracks.size,
		freeBytes: free,
		totalBytes: total,
		boothBytes: (record?.tracks ?? []).reduce((n, t) => n + t.size, 0),
		needsTakeover,
		rekordboxRunning: (opts.rekordboxRunning ?? rekordboxIsRunning)(),
		tooBig: fsType === 'msdos' ? plan.copy.filter((p) => p.bytes > FAT_MAX).map((p) => `${p.desired.artist} — ${p.desired.title}`) : [],
		rekordboxLeftovers: needsTakeover ? cachedLeftoverCount(root, pdbPath, { usbPaths: [...plan.copy, ...plan.keep, ...plan.reanalyse].map((p) => p.usbPath).concat((record?.tracks ?? []).map((t) => t.usbPath)), slots: [] }) : null,
		fileIds: [...desired.tracks.keys()],
	};
}

const leftoverCache = new Map<string, { key: string; count: { tracks: number; bytes: number } }>();
function cachedLeftoverCount(root: string, pdbPath: string, keep: { usbPaths: string[]; slots: string[] }) {
	let st;
	try {
		st = statSync(pdbPath);
	} catch {
		return null;
	}
	const key = `${st.size}:${st.mtimeMs}:${keep.usbPaths.length}`;
	const hit = leftoverCache.get(root);
	if (hit?.key === key) return hit.count;
	const count = countLeftovers(root, readFileSync(pdbPath), keep);
	leftoverCache.set(root, { key, count });
	return count;
}

export async function syncStick(db: Database, root: string, sel: StickSelection, opts: SyncOptions = {}): Promise<SyncResult | { ok: false; problem: SyncProblem }> {
	const progress = (p: SyncProgress) => opts.onProgress?.(p);
	const rekordboxRunning = opts.rekordboxRunning ?? rekordboxIsRunning;
	progress({ phase: 'checking', done: 0, total: 0 });

	// 1. Checks.
	if (rekordboxRunning()) return { ok: false, problem: { kind: 'rekordbox-running' } };
	try {
		mkdirSync(join(root, 'PIONEER/booth'), { recursive: true });
		writeFileSync(join(root, 'PIONEER/booth/.probe'), '');
		rmSync(join(root, 'PIONEER/booth/.probe'));
	} catch {
		return { ok: false, problem: { kind: 'not-writable' } };
	}
	const pdbPath = join(root, 'PIONEER/rekordbox/export.pdb');
	const extPdbPath = join(root, 'PIONEER/rekordbox/exportExt.pdb');
	const record = readRecord(root);
	// The player writes history into the database; only a change elsewhere means something else rewrote it.
	const rewritten = rewrittenElsewhere(pdbPath, record);
	if (rewritten && !opts.confirmTakeover) return { ok: false, problem: { kind: 'takeover-needed', reason: rewritten } };
	// rekordbox's database, read before Booth's replaces it, to find what its export left.
	const oldPdb = rewritten && opts.clearRekordbox ? readFileSync(pdbPath) : null;

	// Read back what the players changed, before anything is written. Not after a takeover: the stick holds rekordbox's data.
	const desired0 = desiredState(db, sel);
	const libOf = (fileId: string) => {
		const d = desired0.tracks.get(fileId);
		if (d) return d;
		const trackId = tracksPlaying(db, fileId)[0];
		const f = db.prepare(`SELECT path FROM audio_file WHERE id = ?`).get(fileId) as { path: string } | null;
		return trackId && f ? { trackId, path: f.path } : null;
	};
	const recordedTrackIds = (record?.tracks ?? []).map((t) => libOf(t.fileId)?.trackId).filter((x): x is string => !!x);
	const rbIndexAll = rekordboxIndexFor(db, [...[...desired0.tracks.values()].map((d) => d.trackId), ...recordedTrackIds]);
	const fromPlayers: FromPlayers = { cues: [], grids: [], notPinned: [], held: [], unreadable: [] };
	let back: ReadBack | null = null;
	/** Tracks picked on the choose screen: written fresh in Booth's form whatever the plan says. */
	const chosen = new Set<string>();
	/** Player picks Booth can't write back yet: left exactly as they are on the stick, like a held track, but settled. */
	const keepAsIs = new Set<string>();
	if (record && !rewritten) {
		if (opts.signal?.aborted) return { ok: false, problem: { kind: 'cancelled', copied: 0 } };
		back = readBack(db, root, record, { rbIndex: rbIndexAll, trackOf: (id) => desired0.tracks.get(id) });
		// Changed on both sides, or Booth can't tell: ask which version each keeps, before anything is saved.
		const rows: ChoiceRow[] = [];
		for (const t of back.tracks) {
			if (t.hold !== 'both' && t.hold !== 'unknown') continue;
			const lib = libOf(t.fileId);
			if (!lib) continue;
			rows.push({
				fileId: t.fileId,
				trackId: lib.trackId,
				label: trackLabel(db, lib.trackId),
				reason: t.hold,
				booth: t.boothNow ? { cues: t.boothNow.cues, grid: t.boothNow.grid } : null,
				player: { cues: t.stick.cues, grid: t.stick.grid },
			});
		}
		let picks: Record<string, ChoicePick> = {};
		if (rows.length && opts.choose) {
			// The wait can be long: note your edits on player-only tracks, so an edit made meanwhile isn't overwritten.
			const mineBefore = new Map(back.tracks.filter((t) => t.case === 'player' && !t.hold).map((t) => [t.fileId, JSON.stringify(yourEdits(db, t.fileId))]));
			const answer = await opts.choose(rows);
			if (!answer || opts.signal?.aborted) return { ok: false, problem: { kind: 'cancelled', copied: 0 } };
			picks = answer;
			for (const t of back.tracks) if (mineBefore.has(t.fileId) && mineBefore.get(t.fileId) !== JSON.stringify(yourEdits(db, t.fileId))) t.hold = 'both';
		}
		const keyOf = new Map(record.tracks.map((t) => [t.fileId, t.analysisKey]));
		const brought: (BroughtBack & { trackId: string })[] = [];
		for (const t of back.tracks) {
			const pick = (t.hold === 'both' || t.hold === 'unknown') && rows.some((r) => r.fileId === t.fileId) ? picks[t.fileId] : undefined;
			// Booth can't build its files for this track now: writing it would leave the stick with no cues at all.
			const cantBuild = !rows.find((r) => r.fileId === t.fileId)?.booth;
			if (pick === 'booth' && cantBuild) continue;
			if (pick === 'booth') {
				// Booth's version goes out; the stick's is overwritten and nothing is saved.
				t.hold = null;
				chosen.add(t.fileId);
				continue;
			}
			if (pick === 'player') {
				// The writer can't put a nudge onto rekordbox's variable-tempo grid yet.
				t.hold = t.stick.grid?.variable && t.stick.grid.offsetMs !== 0 ? 'variable-nudge' : null;
				if (t.hold) continue;
				// Saved to the library; the stick keeps the player's files until Booth can build its own.
				if (cantBuild) keepAsIs.add(t.fileId);
				else chosen.add(t.fileId);
				const lib = libOf(t.fileId);
				// Worked out now, after the choice: it wholly replaces anything you edited while the screen waited.
				if (lib) brought.push({ ...playerVersion(db, t, lib, keyOf.get(t.fileId) ?? '', { whole: true }), trackId: lib.trackId });
				continue;
			}
			if (t.case !== 'player' || t.hold) continue;
			const lib = libOf(t.fileId);
			if (lib) brought.push({ ...playerVersion(db, t, lib, keyOf.get(t.fileId) ?? ''), trackId: lib.trackId });
		}
		const changed = brought.filter((b) => b.cues || b.grid || b.clearGrid);
		const tagged = changed.length ? saveBroughtBack(db, changed) : [];
		if (tagged.length) opts.onEdited?.(tagged);
		const named = (trackId: string): Named => ({ trackId, label: trackLabel(db, trackId) });
		fromPlayers.cues = brought.filter((b) => b.cues).map((b) => named(b.trackId));
		fromPlayers.grids = brought.filter((b) => b.grid?.kind === 'edited').map((b) => named(b.trackId));
		fromPlayers.notPinned = brought.filter((b) => b.notPinned).map((b) => named(b.trackId));
		for (const t of back.tracks) {
			const lib = t.hold && libOf(t.fileId);
			if (t.hold && lib) fromPlayers.held.push({ ...named(lib.trackId), reason: t.hold });
		}
		fromPlayers.unreadable = back.unreadable.map((u) => {
			const lib = libOf(u.fileId);
			return { label: lib ? trackLabel(db, lib.trackId) : (u.usbPath.split('/').pop() ?? u.usbPath), reason: u.reason };
		});
	}

	const { desired, plan, rbIndex, free, fsType } = prepare(db, root, sel, record, opts.freeBytes ?? freeBytesOf, { desired: desired0, rbIndex: rbIndexAll });
	// Held tracks stay exactly as they are on the stick: no copy, no analysis, no removal, the same record entry.
	const heldIds = new Set([...(back?.tracks ?? []).filter((t) => t.hold).map((t) => t.fileId), ...keepAsIs]);
	const heldTracks = (record?.tracks ?? []).filter((t) => heldIds.has(t.fileId));
	plan.copy = plan.copy.filter((p) => !heldIds.has(p.fileId));
	plan.reanalyse = plan.reanalyse.filter((p) => !heldIds.has(p.fileId));
	plan.keep = plan.keep.filter((p) => !heldIds.has(p.fileId));
	plan.remove = plan.remove.filter((t) => !heldIds.has(t.fileId));
	plan.bytesToCopy = plan.copy.reduce((n, p) => n + p.bytes, 0);
	plan.bytesFreed = plan.remove.reduce((n, t) => n + t.size, 0);
	plan.conversions = plan.copy.filter((p) => p.convert).length;
	// Guarded tracks (a player dropped what it can't show) and unreadable ones are rewritten, so the stick holds Booth's full set again.
	const rewrite = new Set([...(back?.tracks ?? []).filter((t) => t.guarded && !t.hold).map((t) => t.fileId), ...(back?.unreadable ?? []).map((u) => u.fileId), ...chosen]);
	plan.reanalyse.push(...plan.keep.filter((p) => rewrite.has(p.fileId)));
	plan.keep = plan.keep.filter((p) => !rewrite.has(p.fileId));
	// Songs in the old playlist folders that can move into place, and where each new copy may go. Only looks, for now.
	const folders = (opts.oldFolders ?? []).filter((f) => f.playlistId in desired.playlistKeys).map((f) => f.path);
	let reuse: Reuse | null = null;
	let placeFrom: Reuse['moves'] = new Map();
	let toMove: PlannedTrack[] = [];
	const recorded = new Set((record?.tracks ?? []).map((t) => t.fileId));
	// A recorded track's path is Booth's own, and its library file changed, so it's always copied again.
	const unplaced = folders.length ? plan.copy : plan.copy.filter((p) => !recorded.has(p.fileId));
	if (unplaced.length || folders.length) {
		// Clearing rekordbox's export deletes these anyway, so Booth can have their paths.
		const going = oldPdb ? findLeftovers(root, oldPdb, { usbPaths: [], slots: [] }).audio : [];
		const found = await findReusable(db, root, folders, unplaced, {
			signal: opts.signal,
			onProgress: (done, total) => progress({ phase: 'reusing', done, total }),
			own: [...(record?.tracks ?? []).map((t) => t.usbPath), ...(record?.claimed ?? []), ...going],
			taken: (record?.tracks ?? []).map((t) => t.usbPath),
		});
		if (opts.signal?.aborted) return { ok: false, problem: { kind: 'cancelled', copied: 0 } };
		if (folders.length) reuse = found;
		placeFrom = found.moves;
		// Something of yours is at the path Booth would use: the track goes beside it.
		for (const p of plan.copy) p.usbPath = found.paths.get(p.fileId) ?? p.usbPath;
		toMove = plan.copy.filter((p) => found.moves.has(p.fileId));
		plan.copy = plan.copy.filter((p) => !found.moves.has(p.fileId));
		plan.bytesToCopy = plan.copy.reduce((n, p) => n + p.bytes, 0);
	}
	if (plan.bytesToCopy + MARGIN > free) return { ok: false, problem: { kind: 'no-space', needed: plan.bytesToCopy + MARGIN, free } };
	if (fsType === 'msdos') {
		const big = plan.copy.filter((p) => p.bytes > FAT_MAX).map((p) => `${p.desired.artist} — ${p.desired.title}`);
		if (big.length) return { ok: false, problem: { kind: 'too-big', files: big } };
	}

	const byFile = new Map((record?.tracks ?? []).map((t) => [t.fileId, t]));
	const failed: SyncResult['failed'] = [];
	const today = new Date().toISOString().slice(0, 10);
	const label = (p: PlannedTrack) => `${p.desired.artist} — ${p.desired.title}`;

	// Until the first sync completes, note which paths were free when it started, so a sync cut short can tell its own files from yours.
	if (record && !record.pdbSha1) {
		const free = [...toMove, ...plan.copy].map((p) => p.usbPath).filter((p) => !existsSync(join(root, p)));
		if (free.length) writeRecord(root, { ...record, claimed: [...new Set([...(record.claimed ?? []), ...free])] });
	}

	// 2. Move, then copy.
	const copied: PlannedTrack[] = [];
	const reused: PlannedTrack[] = [];
	const facts = new Map<string, { size: number; sampleRate: number; bitrate: number }>();
	const noteFacts = (p: PlannedTrack) => {
		const pr = probe(join(root, p.usbPath));
		facts.set(p.fileId, { size: statSync(join(root, p.usbPath)).size, sampleRate: pr.sampleRate, bitrate: pr.bitrate });
	};
	for (const [i, p] of toMove.entries()) {
		if (opts.signal?.aborted) return { ok: false, problem: { kind: 'cancelled', copied: 0 } };
		progress({ phase: 'reusing', done: i, total: toMove.length, current: label(p) });
		await yieldToServer();
		// A song that won't move is copied like any other.
		if (moveIntoPlace(root, placeFrom.get(p.fileId)!, p.usbPath)) {
			noteFacts(p);
			reused.push(p);
		} else plan.copy.push(p);
	}
	const bytesTotal = plan.copy.reduce((a, p) => a + p.bytes, 0);
	let bytesBefore = 0;
	for (const [i, p] of plan.copy.entries()) {
		if (opts.signal?.aborted) return { ok: false, problem: { kind: 'cancelled', copied: copied.length } };
		const step = (bytesDone: number) => progress({ phase: 'copying', done: i, total: plan.copy.length, current: label(p), bytesDone, bytesTotal });
		step(bytesBefore);
		try {
			await copyAudio(p.desired.path, join(root, p.usbPath), p.convert, (n) => step(bytesBefore + Math.min(n, p.bytes)));
			noteFacts(p);
			copied.push(p);
		} catch (e) {
			failed.push({ label: label(p), reason: (e as Error).message });
		}
		bytesBefore += p.bytes;
		progress({ phase: 'copying', done: i + 1, total: plan.copy.length, current: label(p), bytesDone: bytesBefore, bytesTotal });
	}
	if (opts.signal?.aborted) return { ok: false, problem: { kind: 'cancelled', copied: copied.length } };
	/** Tracks whose audio this sync put in place, moved or copied. */
	const placed = [...reused, ...copied];
	const placedIds = new Set(placed.map((p) => p.fileId));
	const reusedIds = new Set(reused.map((p) => p.fileId));
	// A failed re-copy of a track already on the stick leaves its old copy in place: keep it.
	const stillOn = plan.copy.filter((p) => !placedIds.has(p.fileId) && byFile.has(p.fileId));

	// 3. Analysis.
	const usedStems = new Map<string, Set<string>>();
	const slotOf = new Map<string, { folder: string; stem: string }>();
	for (const t of record?.tracks ?? []) {
		if (!desired.tracks.has(t.fileId) && !heldIds.has(t.fileId)) continue;
		slotOf.set(t.fileId, t.anlz);
		usedStems.set(t.anlz.folder, (usedStems.get(t.anlz.folder) ?? new Set()).add(t.anlz.stem));
	}
	const slotFor = (p: PlannedTrack) => {
		const had = slotOf.get(p.fileId);
		if (had && had.folder === anlzFolder(p.usbPath)) return had;
		const folder = anlzFolder(p.usbPath);
		const used = usedStems.get(folder) ?? new Set<string>();
		let n = 0;
		while (used.has(`ANLZ${String(n).padStart(4, '0')}`)) n++;
		const slot = { folder, stem: `ANLZ${String(n).padStart(4, '0')}` };
		usedStems.set(folder, used.add(slot.stem));
		slotOf.set(p.fileId, slot);
		return slot;
	};
	const tempo = new Map<string, number>();
	/** What went into each track's analysis files, as the record keeps it (BOO-212). */
	const wrote = new Map<string, Wrote>();
	const toAnalyse = [...placed, ...plan.reanalyse];
	// Kept tracks from a record written before `wrote` existed: their key matches, so what Booth builds now is what it built then.
	const toWorkOut = plan.keep.filter((p) => p.analysisKey !== 'none' && !byFile.get(p.fileId)?.wrote);
	const analysisTotal = toAnalyse.length + toWorkOut.length;
	for (const [i, p] of toAnalyse.entries()) {
		progress({ phase: 'analysis', done: i, total: analysisTotal, current: label(p) });
		await yieldToServer();
		const slot = slotFor(p);
		const at = join(root, slot.folder, slot.stem);
		const files = analysisFiles(db, p, join(root, p.usbPath), rbIndex);
		if (files) {
			writeAtomic(`${at}.DAT`, files.dat);
			writeAtomic(`${at}.EXT`, files.ext);
			rmSync(`${at}.2EX`, { force: true });
			tempo.set(p.fileId, files.tempoCenti);
			try {
				wrote.set(p.fileId, wroteFrom(db, p.fileId, files));
			} catch {
				// Booth's reader can't read these files back: the track goes without a fingerprint rather than failing the sync.
			}
		} else {
			// No analysis: clear any stale files so the player analyses the track itself.
			for (const ext of ['DAT', 'EXT', '2EX']) rmSync(`${at}.${ext}`, { force: true });
			tempo.set(p.fileId, 0);
		}
	}
	for (const [i, p] of toWorkOut.entries()) {
		progress({ phase: 'analysis', done: toAnalyse.length + i, total: analysisTotal, current: label(p) });
		await yieldToServer();
		try {
			// An edit saved since the plan was made isn't on the stick: no fingerprint, so the read-back's older-record path decides.
			if (analysisKeyFor(db, p.fileId, p.desired.trackId, p.desired.path, p.desired.durationMs, rbIndex) !== p.analysisKey) continue;
			const w = wroteNow(db, root, p, rbIndex);
			if (w) wrote.set(p.fileId, w);
		} catch {
			// Can't be worked out (say, rekordbox's files moved): the track goes without, as before.
		}
	}

	// Artwork: thumbnails of each copied track's picture, shared by hash.
	const artwork = new Map((record?.artwork ?? []).map((a) => [a.hash, a.id]));
	let nextArt = Math.max(0, ...artwork.values()) + 1;
	const artOf = new Map<string, number>();
	for (const [i, p] of placed.entries()) {
		progress({ phase: 'artwork', done: i, total: placed.length, current: label(p) });
		await yieldToServer();
		// A moved song still has its old tags, so the library's picture comes first.
		const [from, orFrom] = reusedIds.has(p.fileId) ? [p.desired.path, join(root, p.usbPath)] : [join(root, p.usbPath), p.desired.path];
		const thumbs = thumbnailsFor(from) ?? thumbnailsFor(orFrom);
		if (!thumbs) {
			artOf.set(p.fileId, 0);
			continue;
		}
		const hash = createHash('sha1').update(thumbs.small).digest('hex');
		let artId = artwork.get(hash);
		const isNew = !artId;
		if (!artId) {
			artId = nextArt++;
			artwork.set(hash, artId);
		}
		// A new id is always written: on a taken-over stick rekordbox's own picture may sit at that path.
		for (const [medium, bytes] of [[false, thumbs.small], [true, thumbs.medium]] as const) {
			const path = join(root, artworkPath(artId, medium));
			if (isNew || !existsSync(path)) writeAtomic(path, bytes);
		}
		artOf.set(p.fileId, artId);
	}

	// The tracks the stick will hold, as the record will describe them.
	const wroteFor = (p: PlannedTrack): { wrote?: Wrote } => {
		const w = tempo.has(p.fileId) ? wrote.get(p.fileId) : (byFile.get(p.fileId)?.wrote ?? wrote.get(p.fileId));
		return w ? { wrote: w } : {};
	};
	const onStick: StickTrack[] = [];
	for (const p of [...placed, ...plan.reanalyse, ...plan.keep, ...stillOn]) {
		const was = byFile.get(p.fileId);
		const f = facts.get(p.fileId);
		const src = statSync(p.desired.path);
		const isPlaced = placedIds.has(p.fileId);
		onStick.push({
			fileId: p.fileId,
			stickTrackId: p.stickTrackId,
			usbPath: p.usbPath,
			size: f?.size ?? was?.size ?? 0,
			source: isPlaced || !was ? { path: p.desired.path, size: src.size, mtimeMs: Math.round(src.mtimeMs) } : was.source,
			converted: p.convert,
			analysisKey: stillOn.includes(p) ? (was?.analysisKey ?? 'none') : p.analysisKey,
			anlz: slotOf.get(p.fileId) ?? was?.anlz ?? { folder: anlzFolder(p.usbPath), stem: 'ANLZ0000' },
			artworkId: artOf.get(p.fileId) ?? was?.artworkId ?? 0,
			sampleRate: f?.sampleRate ?? was?.sampleRate ?? 44100,
			bitrate: f?.bitrate ?? was?.bitrate ?? 0,
			tempoCenti: tempo.get(p.fileId) ?? was?.tempoCenti ?? 0,
			dateAdded: was?.dateAdded ?? today,
			...wroteFor(p),
		});
	}
	onStick.push(...heldTracks);
	const stickIdOfFile = new Map(onStick.map((t) => [t.fileId, t.stickTrackId]));

	// 4. Database.
	progress({ phase: 'database', done: 0, total: 1 });
	const artists = new Map<string, number>();
	const albums = new Map<string, number>();
	const keyIds = new Map<string, number>();
	const trackKeys = keysFor(db, desired);
	const idFor = (m: Map<string, number>, k: string) => {
		let v = m.get(k);
		if (!v) m.set(k, (v = m.size + 1));
		return v;
	};
	// A held track leaving the selection stays on the stick, out of the player's database until it's settled.
	const rows: TrackRow[] = onStick.filter((t) => desired.tracks.has(t.fileId)).map((t) => {
		const d = desired.tracks.get(t.fileId)!;
		const artistId = idFor(artists, d.artist);
		const key = trackKeys.get(t.fileId);
		return {
			id: t.stickTrackId, title: d.title, artistId, albumId: d.album ? idFor(albums, `${artistId}\u0000${d.album}`) : 0,
			genreId: 0, labelId: 0, keyId: key ? idFor(keyIds, key) : 0, artworkId: t.artworkId, sampleRate: t.sampleRate ?? 44100, sampleDepth: 16,
			bitrate: t.bitrate ?? 0, fileSize: t.size, fileType: fileTypeOf(t.usbPath), durationSec: Math.round((d.durationMs ?? 0) / 1000),
			tempoCenti: t.tempoCenti ?? 0, trackNumber: d.trackNumber ?? 0, discNumber: 0, year: d.year ?? 0, rating: 0, colorId: 0,
			dateAdded: t.dateAdded ?? today, analyzePath: `${t.anlz.folder}/${t.anlz.stem}.DAT`, analyzeDate: today,
			comment: '', mixName: '', releaseDate: '', filename: t.usbPath.split('/').pop()!, filePath: t.usbPath,
		};
	});
	const tree: RowBuilder[] = [];
	const entries: RowBuilder[] = [];
	let nextList = 1;
	const walk = (nodes: DesiredNode[], parentId: number) => {
		nodes.forEach((n, sortOrder) => {
			const listId = nextList++;
			tree.push(playlistTreeRow({ id: listId, parentId, sortOrder, isFolder: n.kind === 'folder', name: n.name }));
			if (n.kind === 'folder') walk(n.children, listId);
			else {
				let k = 1;
				for (const f of n.fileIds) {
					const tid = stickIdOfFile.get(f);
					if (tid) entries.push(playlistEntryRow(k++, tid, listId));
				}
			}
		});
	};
	walk(desired.tree, 0);
	// The player's history, for tracks still on the stick. Not when Booth never wrote this database: those ids were rekordbox's.
	const history = record?.pdbSha1 && existsSync(pdbPath) ? readHistory(readFileSync(pdbPath)) : { playlists: [], entries: [] };
	const kept = new Set(onStick.map((t) => t.stickTrackId));
	const albumArtist = new Map([...albums.keys()].map((k) => [k, Number(k.split('\u0000')[0])]));
	const tableRows: Partial<Record<number, RowBuilder[]>> = {
		[Table.tracks]: rows.map(trackRow),
		[Table.artists]: [...artists].map(([name, aid]) => artistRow(aid, name)),
		[Table.albums]: [...albums].map(([k, aid]) => albumRow(aid, albumArtist.get(k)!, k.split('\u0000')[1])),
		[Table.keys]: [...keyIds].map(([name, kid]) => keyRow(kid, name)),
		[Table.artwork]: [...new Set(onStick.map((t) => t.artworkId).filter(Boolean))].map((aid) => artworkRow(aid, artworkPath(aid, false))),
		[Table.playlistTree]: tree,
		[Table.playlistEntries]: entries,
		[Table.historyPlaylists]: history.playlists.map(rawRow),
		[Table.historyEntries]: history.entries.filter((e) => kept.has(e.trackId)).map(historyEntryRow),
	};
	for (const [type, hexRows] of Object.entries(STATIC_ROWS)) tableRows[Number(type)] = hexRows!.map((h) => rawRow(hex(h)));
	const pdb = buildDatabase(Object.values(Table).map((type) => ({ type, rows: tableRows[type] ?? [] })));
	const extPdb = buildDatabase(EXPORT_EXT_TABLES.map((t) => ({ type: t.type, rows: t.rows.map((h) => rawRow(hex(h))) })));
	mkdirSync(dirname(pdbPath), { recursive: true });
	writeFileSync(`${pdbPath}.tmp`, pdb);
	writeFileSync(`${extPdbPath}.tmp`, extPdb);
	if (rekordboxRunning()) {
		rmSync(`${pdbPath}.tmp`, { force: true });
		rmSync(`${extPdbPath}.tmp`, { force: true });
		return { ok: false, problem: { kind: 'rekordbox-running' } };
	}
	renameSync(`${extPdbPath}.tmp`, extPdbPath);
	renameSync(`${pdbPath}.tmp`, pdbPath);

	// 5. Remove what's gone (only what Booth's record says it wrote).
	for (const [i, t] of plan.remove.entries()) {
		progress({ phase: 'cleaning', done: i, total: plan.remove.length });
		await yieldToServer();
		rmSync(join(root, t.usbPath), { force: true });
		for (const ext of ['DAT', 'EXT', '2EX']) rmSync(join(root, t.anlz.folder, `${t.anlz.stem}.${ext}`), { force: true });
		removeEmptyDirs(root, dirname(join(root, t.usbPath)));
	}
	let rekordboxRemoved = 0;
	if (oldPdb) {
		const leftovers = findLeftovers(root, oldPdb, {
			usbPaths: onStick.map((t) => t.usbPath),
			slots: onStick.map((t) => `${t.anlz.folder}/${t.anlz.stem}`),
		});
		progress({ phase: 'cleaning', done: 0, total: leftovers.audio.length });
		removeLeftovers(root, leftovers);
		rekordboxRemoved = leftovers.audio.length;
	}

	// 6. Record.
	const next: StickRecord = {
		version: 1,
		stickId: record?.stickId ?? ulid(),
		writtenAt: new Date().toISOString(),
		pdbSha1: createHash('sha1').update(pdb).digest('hex'),
		contentSha1: contentFingerprint(pdb),
		nextTrackId: plan.nextTrackId,
		tracks: onStick.map((t) => (desired.tracks.has(t.fileId) ? { ...t, key: trackKeys.get(t.fileId) ?? null } : t)),
		artwork: [...artwork].map(([hash, aid]) => ({ id: aid, hash })),
	};
	writeRecord(root, next);

	// 7. Old playlist folders.
	let leftInOldFolders: string[] = [];
	if (reuse) {
		progress({ phase: 'cleaning', done: 0, total: reuse.songs.length });
		const onStickAudio = new Set(placed.map((p) => reuse.fingerprints.get(p.fileId)).filter((f): f is string => !!f));
		// A track that didn't reach the stick keeps its original, though the library has it too.
		const notPlaced = new Set(plan.copy.filter((p) => !placedIds.has(p.fileId)).map((p) => reuse.fingerprints.get(p.fileId)).filter((f): f is string => !!f && !onStickAudio.has(f)));
		leftInOldFolders = await clearOldFolders(db, root, folders, reuse.songs.filter((s) => !s.fingerprint || !notPlaced.has(s.fingerprint)), onStickAudio);
		// Files missing because they're cleared and because the stick is gone look alike: make sure it's still there.
		if (readRecord(root)?.stickId !== next.stickId) throw new Error('the stick went away while its old folders were being cleared');
	}
	progress({ phase: 'done', done: 1, total: 1 });
	return {
		ok: true,
		stickId: next.stickId,
		copied: copied.length,
		reused: reused.length,
		reanalysed: plan.reanalyse.length,
		removed: plan.remove.length,
		kept: plan.keep.length,
		conversions: copied.filter((p) => p.convert).length,
		skipped: desired.skipped,
		failed,
		playlistKeys: desired.playlistKeys,
		rekordboxRemoved,
		leftInOldFolders,
		fromPlayers,
	};
}
