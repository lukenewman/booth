/**
 * What the sticks screen needs, assembled for the routes: each remembered
 * stick with whether it's plugged in, how far behind it is and its sync job,
 * and new drives that could become sticks.
 */
import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { listFolders } from '../library/playlistFolders';
import { previewSync } from './engine';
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
	const stick = createStick(db, name || v.name);
	writeRecord(v.mountPoint, { version: 1, stickId: stick.id, writtenAt: new Date().toISOString(), pdbSha1: null, nextTrackId: 1, tracks: [], artwork: [] });
	forgetVolumeCache();
	return stick;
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
	return {
		stick,
		mounted,
		library: { folders: listFolders(db), playlists: playlists.map((p) => ({ ...p, isSmart: !!p.isSmart })) },
		preview,
		behind: behindBy(db, stick).playlists,
		job: jobFor(id),
	};
}
