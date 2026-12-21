/**
 * What the sticks screen needs, assembled for the routes: each remembered
 * stick with whether it's plugged in, how far behind it is and its sync job,
 * and new drives that could become sticks.
 */
import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { ulid } from 'ulid';
import { listFolders } from '../library/playlistFolders';
import { previewSync } from './engine';
import { desiredState } from './desired';
import { prepForTracks } from '../deck/prep';
import { needsPrep } from '$lib/deck/prep';
import { getTracksByIds } from '../library/queries';
import { jobFor, unanalysed } from './jobs';
import { analysisActive } from '../analysis/queue';
import { matchOnStick, scanStick, type Matched, type OnStick } from './onStick';
import { readRecord, writeRecord } from './record';
import { behindBy, createStick, getStick, isVolumeIgnored, listSticks, rememberVolume, setFound, setSelection, type Stick } from './sticks';
import { forgetVolumeCache, listVolumes, type Volume } from './volumes';

/** A plugged-in drive, as far as the sticks screens are concerned. */
export type StickDrive = Volume & {
	/** Recognised by its drive id because Booth's record on it is gone; the next sync writes everything again. */
	recordLost?: boolean;
};

/** A drive id diskutil gave (parseDiskutilInfo falls back to the mount point when there's none). */
const realUuid = (uuid: string) => !uuid.startsWith('/');

/**
 * The plugged-in drives, each tied to the stick it holds. A drive is a stick by
 * the record on it; one whose record was deleted (the whole PIONEER folder
 * thrown away, say) is still the stick last seen on that drive, rather than a
 * new drive to set up again as a second stick of the same name.
 */
export async function stickDrives(db: Database): Promise<StickDrive[]> {
	const volumes = await listVolumes();
	const sticks = listSticks(db);
	const known = new Set(sticks.map((s) => s.id));
	for (const v of volumes) {
		const s = v.stickId && known.has(v.stickId) ? sticks.find((x) => x.id === v.stickId)! : null;
		if (s && realUuid(v.uuid) && s.volumeUuid !== v.uuid) rememberVolume(db, s.id, v.uuid);
	}
	const mountedIds = new Set(volumes.map((v) => v.stickId).filter(Boolean));
	return volumes.map((v) => {
		if (v.stickId || !realUuid(v.uuid)) return v;
		const s = sticks.find((x) => x.volumeUuid === v.uuid && !mountedIds.has(x.id));
		return s ? { ...v, stickId: s.id, hasRekordboxExport: false, recordLost: true } : v;
	});
}

export async function sticksOverview(db: Database) {
	const volumes = await stickDrives(db);
	const sticks = listSticks(db).map((s) => ({
		id: s.id,
		name: s.name,
		mounted: volumes.find((v) => v.stickId === s.id) ?? null,
		behind: behindBy(db, s).playlists,
		lastSyncedAt: s.lastSyncedAt,
		job: jobFor(s.id),
	}));
	const known = new Set(sticks.map((s) => s.id));
	return { sticks, volumes: volumes.filter((v) => !(v.stickId && known.has(v.stickId)) && !isVolumeIgnored(db, v.uuid)) };
}

export async function mountedVolume(db: Database, stickId: string): Promise<StickDrive | null> {
	return (await stickDrives(db)).find((v) => v.stickId === stickId) ?? null;
}

/**
 * Before syncing a stick recognised by its drive id: put a fresh record back
 * with the stick's id, so the sync keeps it this stick. Its tracks start
 * again (the old record is gone), but finds its audio still there and uses it,
 * rather than putting second copies beside it.
 */
export function restoreRecord(v: StickDrive): void {
	if (!v.recordLost || !v.stickId || readRecord(v.mountPoint)) return;
	writeRecord(v.mountPoint, { version: 1, stickId: v.stickId, writtenAt: new Date().toISOString(), pdbSha1: null, nextTrackId: 1, tracks: [], artwork: [] });
	forgetVolumeCache();
}

/**
 * What a plugged-in drive holds, or null when it can't be read. A drive with
 * Booth's record on it isn't scanned: its playlists are Booth's own.
 */
export async function scanVolume(v: Volume): Promise<OnStick | null> {
	if (readRecord(v.mountPoint)) return null;
	return scanStick(v.mountPoint).catch(() => null);
}

/** For the new-drive page: what the drive holds, matched to Booth's playlists. */
export async function foundOn(db: Database, v: Volume): Promise<Matched | null> {
	const found = await scanVolume(v);
	return found && matchOnStick(db, found);
}

/**
 * Turns a plugged-in drive into a stick: a record on it (so it's recognised)
 * and a row here. The playlists it already holds start ticked, one by one,
 * never as a folder, which would also tick whatever is added to it later.
 */
export async function setUpVolume(db: Database, uuid: string, name: string, found: OnStick | null = null): Promise<Stick | null> {
	const v = (await listVolumes()).find((x) => x.uuid === uuid);
	if (!v) return null;
	const existing = readRecord(v.mountPoint);
	if (existing) return getStick(db, existing.stickId) ?? createStick(db, name, existing.stickId);
	// The record goes on first: a drive Booth can't write to must not leave a stick nothing will ever match.
	const stickId = ulid();
	writeRecord(v.mountPoint, { version: 1, stickId, writtenAt: new Date().toISOString(), pdbSha1: null, nextTrackId: 1, tracks: [], artwork: [] });
	forgetVolumeCache();
	const stick = createStick(db, name || v.name, stickId);
	if (realUuid(v.uuid)) rememberVolume(db, stick.id, v.uuid);
	if (found) {
		const matched = matchOnStick(db, found);
		setFound(db, stick.id, matched);
		setSelection(db, stick.id, { folderIds: [], playlistIds: matched.playlistIds });
	}
	return getStick(db, stick.id);
}

/**
 * The tracks a selection puts on a stick. Resolving it takes ~150 ms on a big
 * library and the page refreshes every few seconds, so it's kept for 10 s per
 * selection; readiness itself is worked out fresh each time.
 */
const selectionCache = new Map<string, { key: string; at: number; trackIds: string[] }>();
function selectedTracks(db: Database, stickId: string, selection: Stick['selection']): string[] {
	const key = JSON.stringify(selection);
	const hit = selectionCache.get(stickId);
	if (hit && hit.key === key && Date.now() - hit.at < 10_000) return hit.trackIds;
	const trackIds = [...new Set([...desiredState(db, selection).tracks.values()].map((t) => t.trackId))];
	selectionCache.set(stickId, { key, at: Date.now(), trackIds });
	return trackIds;
}

export async function stickPage(db: Database, id: string) {
	const stick = getStick(db, id);
	if (!stick) return null;
	const mounted = await mountedVolume(db, id);
	const playlists = db
		.prepare(`SELECT id, name, folder_id AS folderId, rule IS NOT NULL AS isSmart FROM playlist ORDER BY name COLLATE NOCASE`)
		.all() as { id: string; name: string; folderId: string | null; isSmart: number }[];
	let preview = null;
	if (mounted && existsSync(mounted.mountPoint)) {
		const { fileIds, ...rest } = previewSync(db, mounted.mountPoint, stick.selection);
		preview = { ...rest, unanalysed: unanalysed(db, fileIds).length, analysisActive: analysisActive() };
	}
	// What on this stick still needs prep: works unplugged, from what the selection puts on it.
	const trackIds = selectedTracks(db, stick.id, stick.selection);
	const prepMap = prepForTracks(db, trackIds);
	const needIds = trackIds.filter((t) => needsPrep(prepMap.get(t)));
	const rows = getTracksByIds(db, needIds);
	const tracks = needIds.flatMap((t) => (rows.has(t) ? [rows.get(t)!] : []))
		.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
	return {
		stick,
		mounted,
		library: { folders: listFolders(db), playlists: playlists.map((p) => ({ ...p, isSmart: !!p.isSmart })) },
		preview,
		behind: behindBy(db, stick).playlists,
		job: jobFor(id),
		prep: { total: trackIds.length, needs: tracks.length, tracks },
	};
}
