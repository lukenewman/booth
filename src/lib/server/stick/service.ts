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
import { readRecord, writeRecord } from './record';
import { behindBy, createStick, getStick, isVolumeIgnored, listSticks, type Stick } from './sticks';
import { forgetVolumeCache, listVolumes, type Volume } from './volumes';

export function sticksOverview(db: Database) {
	const volumes = listVolumes();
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

export function mountedVolume(stickId: string): Volume | null {
	return listVolumes().find((v) => v.stickId === stickId) ?? null;
}

/** Turns a plugged-in drive into a stick: a record on it (so it's recognised) and a row here. */
export function setUpVolume(db: Database, uuid: string, name: string): Stick | null {
	const v = listVolumes().find((x) => x.uuid === uuid);
	if (!v) return null;
	const existing = readRecord(v.mountPoint);
	if (existing) return getStick(db, existing.stickId) ?? createStick(db, name, existing.stickId);
	// The record goes on first: a drive Booth can't write to must not leave a stick nothing will ever match.
	const stickId = ulid();
	writeRecord(v.mountPoint, { version: 1, stickId, writtenAt: new Date().toISOString(), pdbSha1: null, nextTrackId: 1, tracks: [], artwork: [] });
	forgetVolumeCache();
	return createStick(db, name || v.name, stickId);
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

export function stickPage(db: Database, id: string) {
	const stick = getStick(db, id);
	if (!stick) return null;
	const mounted = mountedVolume(id);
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
