/**
 * The sticks Booth remembers: a name, what's ticked for it, and what was on it
 * at the last sync, so it can say a stick is behind while it's unplugged.
 */
import type { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { desiredState, type StickSelection } from './desired';
import type { SyncResult } from './engine';
import type { Matched } from './onStick';

export interface Stick {
	id: string;
	name: string;
	/** The drive it was last seen on, to recognise it if its record is deleted. */
	volumeUuid: string | null;
	selection: StickSelection;
	lastSyncedAt: string | null;
	lastPlaylistKeys: Record<string, string> | null;
	lastResult: Omit<SyncResult, 'playlistKeys'> | null;
	/** What the drive held when it was set up, matched to Booth's playlists; null when nothing was looked for. */
	found: Matched | null;
	/** The first sync moves songs out of the matched folders and clears them. */
	clearFolders: boolean;
}

interface Row { id: string; name: string; volume_uuid: string | null; selection: string; last_synced_at: string | null; last_playlist_keys: string | null; last_result: string | null; found: string | null; clear_folders: number }

const parse = <T>(s: string | null, fallback: T): T => {
	try {
		return s ? (JSON.parse(s) as T) : fallback;
	} catch {
		return fallback;
	}
};

const toStick = (r: Row): Stick => ({
	id: r.id,
	name: r.name,
	volumeUuid: r.volume_uuid,
	selection: parse(r.selection, { folderIds: [], playlistIds: [] }),
	lastSyncedAt: r.last_synced_at,
	lastPlaylistKeys: parse(r.last_playlist_keys, null),
	lastResult: parse(r.last_result, null),
	found: parse(r.found, null),
	clearFolders: !!r.clear_folders,
});

export function listSticks(db: Database): Stick[] {
	return (db.prepare(`SELECT * FROM stick ORDER BY name COLLATE NOCASE`).all() as Row[]).map(toStick);
}

export function getStick(db: Database, id: string): Stick | null {
	const r = db.prepare(`SELECT * FROM stick WHERE id = ?`).get(id) as Row | null;
	return r ? toStick(r) : null;
}

export function createStick(db: Database, name: string, id = ulid()): Stick {
	db.prepare(`INSERT INTO stick (id, name) VALUES (?, ?)`).run(id, name.trim() || 'Untitled stick');
	return getStick(db, id)!;
}

export function renameStick(db: Database, id: string, name: string): void {
	db.prepare(`UPDATE stick SET name = ? WHERE id = ?`).run(name.trim() || 'Untitled stick', id);
}

/** Remembers the drive a stick is on; a drive holds one stick, so no other keeps that drive. */
export function rememberVolume(db: Database, id: string, uuid: string): void {
	db.prepare(`UPDATE stick SET volume_uuid = NULL WHERE volume_uuid = ? AND id <> ?`).run(uuid, id);
	db.prepare(`UPDATE stick SET volume_uuid = ? WHERE id = ?`).run(uuid, id);
}

export function setSelection(db: Database, id: string, sel: StickSelection): void {
	db.prepare(`UPDATE stick SET selection = ? WHERE id = ?`).run(JSON.stringify({ folderIds: [...new Set(sel.folderIds)], playlistIds: [...new Set(sel.playlistIds)] }), id);
}

export function setFound(db: Database, id: string, found: Matched): void {
	db.prepare(`UPDATE stick SET found = ? WHERE id = ?`).run(JSON.stringify(found), id);
}

export function setClearFolders(db: Database, id: string, on: boolean): void {
	db.prepare(`UPDATE stick SET clear_folders = ? WHERE id = ?`).run(on ? 1 : 0, id);
}

export function deleteStick(db: Database, id: string): void {
	db.prepare(`DELETE FROM stick WHERE id = ?`).run(id);
}

export function recordSync(db: Database, id: string, result: SyncResult): void {
	const { playlistKeys, ...rest } = result;
	db.prepare(`UPDATE stick SET last_synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), last_playlist_keys = ?, last_result = ? WHERE id = ?`).run(JSON.stringify(playlistKeys), JSON.stringify(rest), id);
}

/** Starts a row in the history of syncs (BOO-243); one never finished means Booth quit partway. */
export function startStickSync(db: Database, stickId: string): string {
	const id = ulid();
	db.prepare(`INSERT INTO stick_sync (id, stick_id, started_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run(id, stickId);
	return id;
}

/** `outcome` is 'done' or the problem's kind, never its message. */
export function finishStickSync(db: Database, rowId: string, r: { outcome: string; tookMs: number; tracks: number | null }): void {
	db.prepare(`UPDATE stick_sync SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), outcome = ?, took_ms = ?, tracks = ? WHERE id = ?`).run(r.outcome, Math.round(r.tookMs), r.tracks, rowId);
}

/** Playlists whose stick contents changed since the last sync, including ones added or dropped. */
export function behindBy(db: Database, s: Stick): { playlists: number; changed: string[] } {
	const now = desiredState(db, s.selection).playlistKeys;
	const was = s.lastPlaylistKeys ?? {};
	const changed = [...new Set([...Object.keys(now), ...Object.keys(was)])].filter((k) => now[k] !== was[k]);
	return { playlists: changed.length, changed };
}

/** Every remembered stick's files, for the analysis queue to do first. */
export function stickPriorityFiles(db: Database): string[] {
	const out = new Set<string>();
	for (const s of listSticks(db)) for (const f of desiredState(db, s.selection).tracks.keys()) out.add(f);
	return [...out];
}

export function isVolumeIgnored(db: Database, uuid: string): boolean {
	return !!db.prepare(`SELECT 1 FROM ignored_volume WHERE volume_uuid = ?`).get(uuid);
}

export function ignoreVolume(db: Database, uuid: string): void {
	db.prepare(`INSERT OR IGNORE INTO ignored_volume (volume_uuid) VALUES (?)`).run(uuid);
}

/** Sticks a playlist goes on: ticked directly, or through a ticked folder above it. */
export function sticksForPlaylist(db: Database, playlistId: string): { id: string; name: string }[] {
	const row = db.prepare(`SELECT folder_id AS folderId FROM playlist WHERE id = ?`).get(playlistId) as { folderId: string | null } | null;
	if (!row) return [];
	const parent = db.prepare(`SELECT parent_id AS parentId FROM playlist_folder WHERE id = ?`);
	const folders: string[] = [];
	for (let f = row.folderId; f && !folders.includes(f); f = (parent.get(f) as { parentId: string | null } | null)?.parentId ?? null) folders.push(f);
	return listSticks(db)
		.filter((s) => s.selection.playlistIds.includes(playlistId) || s.selection.folderIds.some((f) => folders.includes(f)))
		.map((s) => ({ id: s.id, name: s.name }));
}
