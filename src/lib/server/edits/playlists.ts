import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import {
  addRelease, addTrack, createPlaylist, createSection, deletePlaylist, getPlaylist, isGigNow, isSmart,
  moveEntry, parseTarget, removeCrateEntry, removeEntry, renamePlaylist, renameSection, reorderSections, reorderTracks,
  sectionOf, setPlaylistRule, setTargetMinutes, setVinylOnly, deleteSection, addMissingEntry,
} from '$lib/server/library/playlists';
import { ulid } from 'ulid';
import { validateRule } from '$lib/smartRule';
import { recordFact } from './facts';
import { journalPaths } from './folders';
import { folderExists, setPlaylistFolder } from '$lib/server/library/playlistFolders';
import { applied, missing, refused, type ApplyDeps, type ApplyResult } from './result';
import type { PlaylistEdit } from './types';

type Meta = Required<JournalMeta>;

const SMART = 'smart playlists are read-only';
const BAD_TARGET = 'targetMinutes must be a positive integer or null';
/** The routes' rule (parseTarget), for edits that never passed through a route. */
const validTarget = (minutes: unknown) => minutes === null || (minutes !== undefined && parseTarget(minutes) !== 'invalid');
const playlistExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM playlist WHERE id = ?`).get(id);

/** Crate row ids now on a playlist: take before a write, pass to journalNewCrateRows after. */
export function crateIds(db: Database, playlistId: string): Set<string> {
  return new Set(getPlaylist(db, playlistId)?.crate.map((c) => c.entryId) ?? []);
}

/**
 * Journal every crate row a write added, including side effects (a sketched
 * track's record, the backfill when a playlist becomes a gig), so replay never
 * has to re-derive them. Same as the desktop's recordNewCrateRows.
 */
export function journalNewCrateRows(db: Database, playlistId: string, before: Set<string>, meta: Meta, deps: ApplyDeps): void {
  for (const c of getPlaylist(db, playlistId)?.crate ?? []) {
    if (before.has(c.entryId) || !c.releaseId) continue;
    deps.journal.playlist(db, playlistId, { action: 'crate-add', entryId: c.entryId, releaseId: c.releaseId, artist: c.artist, title: c.title, year: c.year }, meta);
  }
}

/** What the log needs about one entry, read on its own (not the whole playlist). */
function entryLogged(db: Database, entryId: string): { sectionId: string; sectionName: string; snapshot: { artist: string; title: string; album: string | null; position: string | null } } {
  const r = db
    .prepare(
      `SELECT pt.section_id AS sectionId, s.name AS sectionName, pt.snap_artist AS artist, pt.snap_title AS title, pt.snap_album AS album, pt.snap_position AS position
         FROM playlist_track pt JOIN playlist_section s ON s.id = pt.section_id WHERE pt.id = ?`,
    )
    .get(entryId) as { sectionId: string; sectionName: string; artist: string; title: string; album: string | null; position: string | null };
  return { sectionId: r.sectionId, sectionName: r.sectionName, snapshot: { artist: r.artist, title: r.title, album: r.album, position: r.position } };
}

const entryRow = (db: Database, playlistId: string, entryId: string) =>
  db.prepare(`SELECT id FROM playlist_track WHERE id = ? AND playlist_id = ?`).get(entryId, playlistId) as { id: string } | null;

/**
 * A record dropped on a playlist, as the edits it stands for. A gig crates it;
 * a plain playlist gets the record's tracks it doesn't have yet, in record
 * order (BOO-114). Expanded where the drop happens, so every entry has an id
 * chosen there.
 */
export function expandDrop(db: Database, playlistId: string, releaseId: string): PlaylistEdit[] {
  if (isGigNow(db, playlistId)) return [{ type: 'crate.add', playlistId, releaseId }];
  const have = new Set(
    (db.prepare(`SELECT track_id FROM playlist_track WHERE playlist_id = ? AND track_id IS NOT NULL`).all(playlistId) as { track_id: string }[]).map((r) => r.track_id),
  );
  return (db.prepare(`SELECT id, position FROM track WHERE release_id = ?`).all(releaseId) as { id: string; position: string | null }[])
    .sort((a, b) => (a.position ?? '').localeCompare(b.position ?? '', undefined, { numeric: true }))
    .filter((t) => !have.has(t.id))
    .map((t) => ({ type: 'entry.add' as const, playlistId, entryId: ulid(), trackId: t.id, sectionId: null }));
}

export function applyPlaylist(db: Database, body: PlaylistEdit, meta: Meta, deps: ApplyDeps): ApplyResult {
  const j = (playlistId: string, e: Parameters<ApplyDeps['journal']['playlist']>[2]) => deps.journal.playlist(db, playlistId, e, meta);

  if (body.type === 'playlist.create') {
    if (playlistExists(db, body.playlistId)) return { status: 'stale', reason: 'playlist already exists' };
    const name = body.name.trim();
    if (!name) return refused('name required');
    if (!validTarget(body.targetMinutes)) return refused(BAD_TARGET);
    let rule = null;
    if (body.rule !== null) {
      rule = validateRule(body.rule);
      if (!rule) return refused('invalid rule');
    }
    const created = createPlaylist(db, name, body.targetMinutes, rule, { id: body.playlistId, unsortedId: body.unsortedId });
    j(created.id, { action: 'create', targetMinutes: created.targetMinutes, rule });
    return applied(created);
  }

  if (!playlistExists(db, body.playlistId)) return missing(`playlist not found: ${body.playlistId}`);
  const smart = isSmart(db, body.playlistId);

  switch (body.type) {
    case 'playlist.rename': {
      const name = body.name.trim();
      if (!name) return refused('name required');
      renamePlaylist(db, body.playlistId, name);
      j(body.playlistId, { action: 'rename', name });
      return applied();
    }
    case 'playlist.delete': {
      // Journal first: the name is gone afterwards.
      j(body.playlistId, { action: 'delete' });
      deletePlaylist(db, body.playlistId);
      return applied();
    }
    case 'playlist.target': {
      // Same order as the route: a bad value is 400 before a smart playlist's 409.
      if (!validTarget(body.minutes)) return refused(BAD_TARGET);
      if (smart) return refused(SMART, 409);
      const before = crateIds(db, body.playlistId);
      setTargetMinutes(db, body.playlistId, body.minutes);
      j(body.playlistId, { action: 'target', minutes: body.minutes });
      journalNewCrateRows(db, body.playlistId, before, meta, deps);
      return applied();
    }
    case 'playlist.vinylOnly': {
      if (smart) return refused(SMART, 409);
      setVinylOnly(db, body.playlistId, body.on);
      j(body.playlistId, { action: 'vinyl-only', on: body.on });
      return applied();
    }
    case 'playlist.rule': {
      if (!smart) return refused('not a smart playlist', 409);
      const rule = validateRule(body.rule);
      if (!rule) return refused('invalid rule');
      setPlaylistRule(db, body.playlistId, rule);
      j(body.playlistId, { action: 'rule', rule });
      return applied({ rule });
    }
    case 'section.add': {
      if (smart) return refused(SMART, 409);
      const name = body.name.trim();
      if (!name) return refused('name required');
      if (sectionOf(db, body.playlistId, body.sectionId)) return { status: 'stale', reason: 'section already exists' };
      const before = crateIds(db, body.playlistId);
      const s = createSection(db, body.playlistId, name, body.sectionId);
      j(body.playlistId, { action: 'section-add', sectionId: s.id, name: s.name });
      journalNewCrateRows(db, body.playlistId, before, meta, deps);
      return applied(s);
    }
    case 'section.rename': {
      if (smart) return refused(SMART, 409);
      const name = body.name.trim();
      if (!name) return refused('name required');
      if (!sectionOf(db, body.playlistId, body.sectionId)) return missing(`section not found: ${body.sectionId}`);
      renameSection(db, body.playlistId, body.sectionId, name);
      j(body.playlistId, { action: 'section-rename', sectionId: body.sectionId, name });
      return applied();
    }
    case 'section.delete': {
      if (smart) return refused(SMART, 409);
      const s = sectionOf(db, body.playlistId, body.sectionId);
      if (!s) return missing(`section not found: ${body.sectionId}`);
      if (s.isUnsorted) return refused('Unsorted cannot be deleted');
      deleteSection(db, body.playlistId, body.sectionId);
      j(body.playlistId, { action: 'section-delete', sectionId: body.sectionId });
      return applied();
    }
    case 'section.order': {
      if (smart) return refused(SMART, 409);
      reorderSections(db, body.playlistId, body.sectionIds);
      j(body.playlistId, { action: 'section-order', sectionIds: body.sectionIds });
      return applied();
    }
    case 'entry.add': {
      if (smart) return refused(SMART, 409);
      if (!db.prepare(`SELECT 1 FROM track WHERE id = ?`).get(body.trackId)) return missing(`track not found: ${body.trackId}`);
      if (body.sectionId && !sectionOf(db, body.playlistId, body.sectionId)) return missing(`section not found: ${body.sectionId}`);
      // Only a gig can gain crate rows from an add; reading the whole playlist
      // for every entry made big imports take minutes (review, 2026-11-22).
      const gig = isGigNow(db, body.playlistId);
      const before = gig ? crateIds(db, body.playlistId) : null;
      const res = addTrack(db, body.playlistId, body.trackId, body.sectionId ?? undefined, body.entryId);
      if (res.added) {
        const e = entryLogged(db, res.entryId);
        j(body.playlistId, { action: 'track-add', entryId: res.entryId, sectionId: e.sectionId, sectionName: res.sectionName, trackId: body.trackId, ...e.snapshot });
        if (before) journalNewCrateRows(db, body.playlistId, before, meta, deps);
        // On a gig the add puts the record in the crate too. Stamp that fact, so
        // an older crate removal arriving later is stale rather than undoing it.
        const rel = (db.prepare(`SELECT release_id FROM track WHERE id = ?`).get(body.trackId) as { release_id: string | null }).release_id;
        if (rel && isGigNow(db, body.playlistId)) {
          recordFact(db, `crate:${body.playlistId}:${rel}`, meta);
        }
      }
      return applied({ added: res.added, sectionName: res.sectionName });
    }
    case 'playlist.folder': {
      if (body.folderId && !folderExists(db, body.folderId)) return missing(`folder not found: ${body.folderId}`);
      setPlaylistFolder(db, body.playlistId, body.folderId);
      journalPaths(db, [body.playlistId], meta, deps);
      return applied();
    }
    case 'entry.addMissing': {
      if (smart) return refused(SMART, 409);
      if (entryRow(db, body.playlistId, body.entryId)) return { status: 'stale', reason: 'entry already exists' };
      const snap = { artist: body.artist, title: body.title, album: body.album, position: body.position };
      addMissingEntry(db, body.playlistId, body.entryId, snap);
      const e = entryLogged(db, body.entryId);
      j(body.playlistId, { action: 'track-add', entryId: body.entryId, sectionId: e.sectionId, sectionName: e.sectionName, trackId: null, ...snap });
      return applied({ added: true });
    }
    case 'entry.remove': {
      if (smart) return refused(SMART, 409);
      if (!entryRow(db, body.playlistId, body.entryId)) return missing(`entry not found: ${body.entryId}`);
      removeEntry(db, body.playlistId, body.entryId);
      j(body.playlistId, { action: 'track-remove', entryId: body.entryId });
      return applied();
    }
    case 'entry.move': {
      if (smart) return refused(SMART, 409);
      if (!entryRow(db, body.playlistId, body.entryId)) return missing(`entry not found: ${body.entryId}`);
      const section = sectionOf(db, body.playlistId, body.sectionId);
      if (!section) return missing(`section not found: ${body.sectionId}`);
      moveEntry(db, body.playlistId, body.entryId, body.sectionId, body.index);
      j(body.playlistId, { action: 'track-move', entryId: body.entryId, sectionId: body.sectionId, sectionName: section.name, index: body.index });
      return applied();
    }
    case 'entry.order': {
      if (smart) return refused(SMART, 409);
      reorderTracks(db, body.playlistId, body.trackIds);
      const unsorted = getPlaylist(db, body.playlistId)?.sections.find((s) => s.isUnsorted);
      if (unsorted) j(body.playlistId, { action: 'track-order', sectionId: unsorted.id, entryIds: unsorted.entries.map((e) => e.entryId) });
      return applied();
    }
    case 'crate.add': {
      if (smart) return refused(SMART, 409);
      if (!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(body.releaseId)) return missing(`release not found: ${body.releaseId}`);
      const before = crateIds(db, body.playlistId);
      const res = addRelease(db, body.playlistId, body.releaseId);
      journalNewCrateRows(db, body.playlistId, before, meta, deps);
      return applied({ kind: 'crated', added: res.added });
    }
    case 'crate.remove': {
      if (smart) return refused(SMART, 409);
      const before = getPlaylist(db, body.playlistId)!;
      const row = before.crate.find((c) => c.releaseId === body.releaseId);
      if (!row) return missing(`release not in the crate: ${body.releaseId}`);
      const going = before.sections.flatMap((s) => s.entries).filter((e) => e.track?.release_id === body.releaseId);
      const { removedTracks } = removeCrateEntry(db, body.playlistId, row.entryId);
      for (const e of going) j(body.playlistId, { action: 'track-remove', entryId: e.entryId });
      j(body.playlistId, { action: 'crate-remove', entryId: row.entryId });
      return applied({ removedTracks });
    }
  }
}
