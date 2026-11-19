import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import {
  createPlaylist, createSection, deletePlaylist, getPlaylist, isSmart, renamePlaylist, renameSection,
  reorderSections, sectionOf, setPlaylistRule, setTargetMinutes, setVinylOnly, deleteSection,
} from '$lib/server/library/playlists';
import { validateRule } from '$lib/smartRule';
import { applied, missing, refused, type ApplyDeps, type ApplyResult } from './result';
import type { PlaylistEdit } from './types';

type Meta = Required<JournalMeta>;

const SMART = 'smart playlists are read-only';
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

export function applyPlaylist(db: Database, body: PlaylistEdit, meta: Meta, deps: ApplyDeps): ApplyResult {
  const j = (playlistId: string, e: Parameters<ApplyDeps['journal']['playlist']>[2]) => deps.journal.playlist(db, playlistId, e, meta);

  if (body.type === 'playlist.create') {
    if (playlistExists(db, body.playlistId)) return { status: 'stale', reason: 'playlist already exists' };
    const name = body.name.trim();
    if (!name) return refused('name required');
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
    default:
      return refused(`${body.type} is not supported yet`, 400);
  }
}
