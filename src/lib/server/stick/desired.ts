/**
 * What a stick should hold, worked out from the folders and playlists ticked
 * for it. A ticked folder means everything under it now, so a playlist added to
 * it later joins the next sync. The stick's folder tree mirrors Booth's for what
 * is included. A gig becomes a folder: one playlist per section, then the whole
 * set. Smart playlists contribute the tracks they hold at sync time. A ticked
 * playlist with nothing playable right now still goes on, empty, so the stick
 * shows everything that was ticked and fills it at a later sync (BOO-267).
 */
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { getPlaylist, type PlaylistDetail } from '../library/playlists';
import { listFolders, type PlaylistFolder } from '../library/playlistFolders';

export interface StickSelection {
	folderIds: string[];
	playlistIds: string[];
}

export interface DesiredTrack {
	trackId: string;
	fileId: string;
	path: string;
	title: string;
	artist: string;
	album: string | null;
	year: number | null;
	genre: string | null;
	durationMs: number | null;
	trackNumber: number | null;
}

export type DesiredNode =
	| { kind: 'folder'; name: string; children: DesiredNode[] }
	| { kind: 'playlist'; name: string; fileIds: string[] };

export interface DesiredState {
	tree: DesiredNode[];
	/** By file id: one file in several playlists is one stick track. */
	tracks: Map<string, DesiredTrack>;
	skipped: { label: string; reason: 'no file' | 'missing' }[];
	/** Playlists (and gigs) going on empty: nothing playable in them right now. */
	empty: string[];
	/** Playlist id → hash of what it puts on the stick, for "this stick is behind". */
	playlistKeys: Record<string, string>;
}

interface FileRow { fileId: string; path: string; present: number }

export function desiredState(db: Database, sel: StickSelection): DesiredState {
	const tracks = new Map<string, DesiredTrack>();
	const skipped: DesiredState['skipped'] = [];
	const skippedSeen = new Set<string>();
	const playlistKeys: Record<string, string> = {};
	const empty: string[] = [];

	const folders = listFolders(db);
	const childrenOf = new Map<string | null, PlaylistFolder[]>();
	for (const f of folders) childrenOf.set(f.parentId, [...(childrenOf.get(f.parentId) ?? []), f]);
	const playlistsIn = new Map<string | null, { id: string; name: string }[]>();
	for (const p of db.prepare(`SELECT id, name, folder_id AS folderId FROM playlist ORDER BY name COLLATE NOCASE`).all() as { id: string; name: string; folderId: string | null }[]) {
		playlistsIn.set(p.folderId, [...(playlistsIn.get(p.folderId) ?? []), p]);
	}
	const parentOf = new Map(folders.map((f) => [f.id, f.parentId]));
	const folderOfPlaylist = new Map<string, string | null>();
	for (const [folderId, list] of playlistsIn) for (const p of list) folderOfPlaylist.set(p.id, folderId);

	const fileFor = db.prepare(
		`SELECT f.id AS fileId, f.path, f.present FROM source_link sl JOIN audio_file f ON f.id = sl.external_id
		  WHERE sl.entity_kind = 'track' AND sl.source = 'local' AND sl.entity_id = ?`,
	);
	const facts = db.prepare(
		`SELECT t.title, a.name AS artist, t.album, r.year, t.duration_ms AS durationMs, t.position
		   FROM track t JOIN artist a ON a.id = t.artist_id LEFT JOIN release r ON r.id = t.release_id WHERE t.id = ?`,
	);
	const skip = (label: string, reason: 'no file' | 'missing') => {
		if (skippedSeen.has(label)) return;
		skippedSeen.add(label);
		skipped.push({ label, reason });
	};

	/** The playable file ids of a run of playlist entries, in order, registering each file's track. */
	const fileIdsOf = (entries: PlaylistDetail['sections'][number]['entries']): string[] => {
		const out: string[] = [];
		for (const e of entries) {
			const label = `${e.track?.artist ?? e.snapshot.artist} — ${e.track?.title ?? e.snapshot.title}`;
			if (!e.track) {
				skip(label, 'missing');
				continue;
			}
			const f = fileFor.get(e.track.id) as FileRow | null;
			if (!f) {
				skip(label, 'no file');
				continue;
			}
			if (!f.present || !existsSync(f.path)) {
				skip(label, 'missing');
				continue;
			}
			if (!tracks.has(f.fileId)) {
				const t = facts.get(e.track.id) as { title: string; artist: string; album: string | null; year: number | null; durationMs: number | null; position: string | null };
				const n = Number.parseInt(t.position ?? '', 10);
				tracks.set(f.fileId, {
					trackId: e.track.id, fileId: f.fileId, path: f.path, title: t.title, artist: t.artist, album: t.album,
					year: t.year, genre: null, durationMs: t.durationMs, trackNumber: Number.isFinite(n) ? n : null,
				});
			}
			if (!out.includes(f.fileId)) out.push(f.fileId);
		}
		return out;
	};

	const pathOf = (folderId: string | null): string[] => {
		const names: string[] = [];
		for (let f = folderId; f; f = parentOf.get(f) ?? null) names.unshift(folders.find((x) => x.id === f)?.name ?? '');
		return names;
	};
	const keyOf = (id: string, nodes: DesiredNode[]) => {
		const h = createHash('sha1').update(JSON.stringify([pathOf(folderOfPlaylist.get(id) ?? null), nodes]));
		playlistKeys[id] = h.digest('hex');
	};

	/** A playlist's stick nodes: one playlist, or a gig's folder (just the whole set, empty, when nothing in it plays). */
	const playlistNode = (id: string): DesiredNode | null => {
		const p = getPlaylist(db, id);
		if (!p) return null;
		let node: DesiredNode;
		if (p.isGig) {
			const children: DesiredNode[] = [];
			const all: string[] = [];
			for (const s of p.sections) {
				const ids = fileIdsOf(s.entries);
				if (!ids.length) continue;
				children.push({ kind: 'playlist', name: s.name, fileIds: ids });
				for (const f of ids) if (!all.includes(f)) all.push(f);
			}
			node = { kind: 'folder', name: p.name, children: [...children, { kind: 'playlist', name: p.name, fileIds: all }] };
			if (!all.length) empty.push(p.name);
		} else {
			const ids = fileIdsOf(p.sections.flatMap((s) => s.entries));
			node = { kind: 'playlist', name: p.name, fileIds: ids };
			if (!ids.length) empty.push(p.name);
		}
		keyOf(id, [node]);
		return node;
	};

	const folderNode = (f: PlaylistFolder): DesiredNode | null => {
		const sub = (childrenOf.get(f.id) ?? []).map(folderNode).filter((n): n is DesiredNode => n !== null);
		const lists = (playlistsIn.get(f.id) ?? []).map((p) => playlistNode(p.id)).filter((n): n is DesiredNode => n !== null);
		const children = [...sub, ...lists];
		return children.length ? { kind: 'folder', name: f.name, children } : null;
	};

	// Ticked folders, minus any inside another ticked folder; ticked playlists outside them.
	const ticked = new Set(sel.folderIds);
	const coveredByFolder = (folderId: string | null): boolean => {
		for (let f = folderId; f; f = parentOf.get(f) ?? null) if (ticked.has(f)) return true;
		return false;
	};
	const topFolders = folders.filter((f) => ticked.has(f.id) && !coveredByFolder(f.parentId));
	const tree: DesiredNode[] = [
		...topFolders.map(folderNode).filter((n): n is DesiredNode => n !== null),
		...sel.playlistIds
			.filter((id) => !coveredByFolder(folderOfPlaylist.get(id) ?? null))
			.map(playlistNode)
			.filter((n): n is DesiredNode => n !== null),
	];
	return { tree, tracks, skipped, empty, playlistKeys };
}
