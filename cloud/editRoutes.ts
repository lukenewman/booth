import type { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { MAX_NOTE_LENGTH, MAX_TAPPED_BPM, MIN_TAPPED_BPM } from '../src/lib/server/library/annotations';
import { expandDrop } from '../src/lib/server/edits/playlists';
import { DECISION_SETTLES, type EditBody } from '../src/lib/server/edits/types';
import { getPlaylist, isSmart, listPlaylists, parseTarget, sectionOf } from '../src/lib/server/library/playlists';
import { validateRule } from '../src/lib/smartRule';

/**
 * The phone app's edit endpoints on the cloud, at the desktop's paths and with
 * its response shapes, so the same interface works against either. Each
 * request becomes one or more edit bodies (ids chosen here, as the desktop
 * route would), which the server logs and applies; `respond` shapes the reply
 * from the apply results the way the desktop route does, and `answerEdit`
 * turns a failed result into the desktop route's error.
 *
 * Checks the desktop route makes before it writes (a smart playlist, a missing
 * playlist or track) are made here too, so a request that would have been
 * refused as a whole is refused before any of its edits are logged.
 */

export interface EditOutcome { status: string; reason?: string; code?: number; data?: unknown }
export interface Reply { status: number; body: unknown }

export type EditPlan =
  | {
      kind: 'edits';
      bodies: EditBody[];
      respond: (db: Database, results: EditOutcome[]) => Reply;
      /** The desktop answers a vanished finding with 400, not 404. */
      missingStatus?: number;
      /** Routes that have always answered errors as { error } rather than { message }. */
      errorKey?: 'error';
    }
  | { kind: 'error'; status: number; body: unknown };

const NEEDS_MAC: EditPlan = { kind: 'error', status: 409, body: { error: 'needs_mac', message: 'This needs your Mac.' } };
const SMART = 'smart playlists are read-only';
const err = (status: number, message: string): EditPlan => ({ kind: 'error', status, body: { message } });
const trackCount = (db: Database, playlistId: string) => listPlaylists(db).find((p) => p.id === playlistId)?.trackCount ?? 0;
const dataOf = <T>(results: EditOutcome[]) => results[0]?.data as T | undefined;
const plain = (status = 200) => (_db: Database, results: EditOutcome[]): Reply => ({ status, body: dataOf(results) ?? null });
const noContent = (): Reply => ({ status: 204, body: null });
const playlistExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM playlist WHERE id = ?`).get(id);
const strings = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null);

/**
 * The reply for a request whose edits didn't all go through: the first
 * failure decides it, mapped the way the desktop's applyLocal maps it. Null
 * when every edit applied (or was stale, which the desktop never sees).
 */
export function editFailure(plan: Extract<EditPlan, { kind: 'edits' }>, results: EditOutcome[]): Reply | null {
  const bad = results.find((r) => r.status === 'invalid' || r.status === 'missing' || r.status === 'refused' || r.status === 'failed' || r.status === 'logged');
  if (!bad) return null;
  const status =
    bad.status === 'invalid' ? 400
    : bad.status === 'missing' ? (plan.missingStatus ?? 404)
    : bad.status === 'refused' ? (bad.code ?? 400)
    : bad.status === 'failed' ? 500
    : 503; // 'logged': no library yet; the server answers 503 before this can happen.
  const reason = bad.reason ?? (bad.status === 'logged' ? 'Waiting for your Mac to send the library.' : bad.status);
  if (plan.errorKey === 'error') return { status, body: { error: status === 404 ? 'not_found' : reason } };
  return { status, body: { message: reason } };
}

export function planEdit(db: Database, method: string, path: string, json: any): EditPlan | null {
  const m = (re: RegExp) => path.match(re);
  let g: RegExpMatchArray | null;

  // Annotations.
  if ((g = m(/^\/api\/library\/tracks\/([^/]+)\/star$/)) && (method === 'PUT' || method === 'DELETE'))
    return { kind: 'edits', bodies: [{ type: 'track.star', trackId: g[1], starred: method === 'PUT' }], respond: plain() };
  if ((g = m(/^\/api\/library\/tracks\/([^/]+)\/note$/)) && method === 'PUT') {
    if (json === null || typeof json !== 'object' || (json.note !== null && typeof json.note !== 'string')) return err(400, 'note must be a string or null');
    if (typeof json.note === 'string' && json.note.length > MAX_NOTE_LENGTH * 4) return err(413, 'note too long');
    return { kind: 'edits', bodies: [{ type: 'track.note', trackId: g[1], note: json.note ?? null }], respond: plain() };
  }
  if ((g = m(/^\/api\/library\/tracks\/([^/]+)\/bpm$/)) && method === 'PUT') {
    if (json === null || typeof json !== 'object' || (json.bpm !== null && typeof json.bpm !== 'number')) return err(400, 'bpm must be a number or null');
    if (typeof json.bpm === 'number' && (!Number.isFinite(json.bpm) || json.bpm < MIN_TAPPED_BPM || json.bpm > MAX_TAPPED_BPM))
      return err(400, `bpm must be between ${MIN_TAPPED_BPM} and ${MAX_TAPPED_BPM}`);
    return { kind: 'edits', bodies: [{ type: 'track.bpm', trackId: g[1], bpm: json.bpm ?? null }], respond: plain() };
  }
  if ((g = m(/^\/api\/library\/releases\/([^/]+)\/vet$/)) && (method === 'PUT' || method === 'DELETE'))
    return { kind: 'edits', bodies: [{ type: 'release.vet', releaseId: g[1], vetted: method === 'PUT' }], respond: plain() };
  if ((g = m(/^\/api\/library\/releases\/([^/]+)\/genres$/)) && (method === 'PUT' || method === 'DELETE')) {
    if (!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(g[1])) return { kind: 'error', status: 404, body: { error: 'not_found' } };
    if (method === 'DELETE') return { kind: 'edits', bodies: [{ type: 'release.tags', releaseId: g[1], tags: null }], respond: plain(), errorKey: 'error' };
    if (!Array.isArray(json?.genres) || !Array.isArray(json?.styles)) return { kind: 'error', status: 400, body: { error: 'bad body' } };
    return { kind: 'edits', bodies: [{ type: 'release.tags', releaseId: g[1], tags: { genres: json.genres, styles: json.styles } }], respond: plain(), errorKey: 'error' };
  }
  if ((g = m(/^\/api\/genres\/styles\/([^/]+)\/color$/)) && method === 'PUT') {
    let style: string;
    try { style = decodeURIComponent(g[1]).trim(); } catch { return { kind: 'error', status: 400, body: { error: 'bad style' } }; }
    const slot = typeof json?.slot === 'number' ? json.slot : NaN;
    return { kind: 'edits', bodies: [{ type: 'style.color', style, slot }], respond: plain(), errorKey: 'error' };
  }

  // Playlists.
  if (path === '/api/playlists' && method === 'POST') {
    const name = typeof json?.name === 'string' ? json.name.trim() : '';
    if (!name) return err(400, 'name required');
    const target = parseTarget(json?.targetMinutes);
    if (target === 'invalid') return err(400, 'targetMinutes must be a positive integer or null');
    let rule = null;
    if (json?.rule !== undefined && json?.rule !== null) {
      rule = validateRule(json.rule);
      if (!rule) return err(400, 'invalid rule');
    }
    return { kind: 'edits', bodies: [{ type: 'playlist.create', playlistId: ulid(), unsortedId: ulid(), name, targetMinutes: target ?? null, rule }], respond: plain(201) };
  }

  if ((g = m(/^\/api\/playlists\/([^/]+)$/))) {
    const id = g[1];
    if (method === 'DELETE') return { kind: 'edits', bodies: [{ type: 'playlist.delete', playlistId: id }], respond: noContent };
    if (method === 'PATCH') {
      if (!getPlaylist(db, id)) return err(404, `playlist not found: ${id}`);
      const name = typeof json?.name === 'string' ? json.name.trim() : undefined;
      const target = parseTarget(json?.targetMinutes);
      if (target === 'invalid') return err(400, 'targetMinutes must be a positive integer or null');
      if (json?.vinylOnly !== undefined && typeof json.vinylOnly !== 'boolean') return err(400, 'vinylOnly must be a boolean');
      const vinylOnly: boolean | undefined = json?.vinylOnly;
      if (name === undefined && target === undefined && vinylOnly === undefined) return err(400, 'name, targetMinutes or vinylOnly required');
      // A smart playlist can be renamed, but a set length would make it a gig.
      if ((target !== undefined || vinylOnly !== undefined) && isSmart(db, id)) return err(409, SMART);
      if (name !== undefined && !name) return err(400, 'name required');
      const bodies: EditBody[] = [];
      if (name !== undefined) bodies.push({ type: 'playlist.rename', playlistId: id, name });
      if (target !== undefined) bodies.push({ type: 'playlist.target', playlistId: id, minutes: target });
      if (vinylOnly !== undefined) bodies.push({ type: 'playlist.vinylOnly', playlistId: id, on: vinylOnly });
      return {
        kind: 'edits', bodies,
        respond: (d) => {
          const p = getPlaylist(d, id);
          return p ? { status: 200, body: { id: p.id, name: p.name, targetMinutes: p.targetMinutes, vinylOnly: p.vinylOnly } } : { status: 404, body: { message: `playlist not found: ${id}` } };
        },
      };
    }
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/rule$/)) && method === 'PUT') {
    if (!playlistExists(db, g[1])) return err(404, `playlist not found: ${g[1]}`);
    if (!isSmart(db, g[1])) return err(409, 'not a smart playlist');
    const rule = validateRule(json?.rule);
    if (!rule) return err(400, 'invalid rule');
    return { kind: 'edits', bodies: [{ type: 'playlist.rule', playlistId: g[1], rule }], respond: plain() };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/sections$/)) && (method === 'POST' || method === 'PATCH')) {
    const id = g[1];
    if (isSmart(db, id)) return err(409, SMART);
    if (method === 'POST') {
      const name = typeof json?.name === 'string' ? json.name.trim() : '';
      if (!name) return err(400, 'name required');
      if (!getPlaylist(db, id)) return err(404, `playlist not found: ${id}`);
      return { kind: 'edits', bodies: [{ type: 'section.add', playlistId: id, sectionId: ulid(), name }], respond: plain(201) };
    }
    const order = strings(json?.order);
    if (!order) return err(400, 'order array required');
    if (!getPlaylist(db, id)) return err(404, `playlist not found: ${id}`);
    return { kind: 'edits', bodies: [{ type: 'section.order', playlistId: id, sectionIds: order }], respond: noContent };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/sections\/([^/]+)$/)) && (method === 'PATCH' || method === 'DELETE')) {
    const [, id, sectionId] = g;
    if (isSmart(db, id)) return err(409, SMART);
    if (method === 'DELETE') return { kind: 'edits', bodies: [{ type: 'section.delete', playlistId: id, sectionId }], respond: noContent };
    const name = typeof json?.name === 'string' ? json.name.trim() : '';
    if (!name) return err(400, 'name required');
    if (!sectionOf(db, id, sectionId)) return err(404, `section not found: ${sectionId}`);
    return { kind: 'edits', bodies: [{ type: 'section.rename', playlistId: id, sectionId, name }], respond: noContent };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/tracks$/)) && (method === 'POST' || method === 'PATCH')) {
    const id = g[1];
    if (isSmart(db, id)) return err(409, SMART);
    if (method === 'POST') {
      const trackId = typeof json?.trackId === 'string' ? json.trackId : '';
      const sectionId = typeof json?.sectionId === 'string' ? json.sectionId : null;
      if (!trackId) return err(400, 'trackId required');
      if (!playlistExists(db, id)) return err(404, `playlist not found: ${id}`);
      if (!db.prepare(`SELECT 1 FROM track WHERE id = ?`).get(trackId)) return err(404, `track not found: ${trackId}`);
      if (sectionId && !sectionOf(db, id, sectionId)) return err(404, `section not found: ${sectionId}`);
      return {
        kind: 'edits', bodies: [{ type: 'entry.add', playlistId: id, entryId: ulid(), trackId, sectionId }],
        respond: (d, r) => {
          const data = dataOf<{ added: boolean; sectionName: string }>(r);
          return { status: 200, body: { added: data?.added ?? false, sectionName: data?.sectionName ?? null, trackCount: trackCount(d, id) } };
        },
      };
    }
    const order = strings(json?.order);
    if (!order) return err(400, 'order array required');
    return { kind: 'edits', bodies: [{ type: 'entry.order', playlistId: id, trackIds: order }], respond: noContent };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/tracks\/([^/]+)$/)) && method === 'DELETE') {
    const [, id, trackId] = g;
    if (isSmart(db, id)) return err(409, SMART);
    const row = db.prepare(`SELECT id FROM playlist_track WHERE playlist_id = ? AND track_id = ?`).get(id, trackId) as { id: string } | null;
    // Nothing to remove: the desktop answers the count without writing.
    if (!row) return { kind: 'error', status: 200, body: { trackCount: trackCount(db, id) } };
    return { kind: 'edits', bodies: [{ type: 'entry.remove', playlistId: id, entryId: row.id }], respond: (d) => ({ status: 200, body: { trackCount: trackCount(d, id) } }) };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/entries\/([^/]+)$/)) && (method === 'PATCH' || method === 'DELETE')) {
    const [, id, entryId] = g;
    if (isSmart(db, id)) return err(409, SMART);
    if (method === 'DELETE') return { kind: 'edits', bodies: [{ type: 'entry.remove', playlistId: id, entryId }], respond: (d) => ({ status: 200, body: { trackCount: trackCount(d, id) } }) };
    const sectionId = typeof json?.sectionId === 'string' ? json.sectionId : '';
    const index = typeof json?.index === 'number' && Number.isInteger(json.index) ? json.index : -1;
    if (!sectionId || index < 0) return err(400, 'sectionId and a non-negative integer index required');
    return { kind: 'edits', bodies: [{ type: 'entry.move', playlistId: id, entryId, sectionId, index }], respond: noContent };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/crate$/)) && method === 'POST') {
    const id = g[1];
    if (isSmart(db, id)) return err(409, SMART);
    const releaseId = typeof json?.releaseId === 'string' ? json.releaseId : '';
    if (!releaseId) return err(400, 'releaseId required');
    if (!getPlaylist(db, id)) return err(404, `playlist not found: ${id}`);
    if (!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(releaseId)) return err(404, `release not found: ${releaseId}`);
    const crated = (_d: Database, r: EditOutcome[]): Reply => ({ status: 200, body: { kind: 'crated', added: dataOf<{ added: boolean }>(r)?.added ?? false } });
    if (json?.drop === true) {
      const bodies = expandDrop(db, id, releaseId);
      if (bodies.length === 1 && bodies[0].type === 'crate.add') return { kind: 'edits', bodies, respond: crated };
      return {
        kind: 'edits', bodies,
        respond: (_d, r) => ({ status: 200, body: { kind: 'tracks', added: r.filter((x) => (x.data as { added?: boolean } | undefined)?.added).length } }),
      };
    }
    return { kind: 'edits', bodies: [{ type: 'crate.add', playlistId: id, releaseId }], respond: crated };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/crate\/([^/]+)$/)) && method === 'DELETE') {
    const [, id, entryId] = g;
    if (isSmart(db, id)) return err(409, SMART);
    const before = getPlaylist(db, id);
    if (!before) return err(404, `playlist not found: ${id}`);
    const row = before.crate.find((c) => c.entryId === entryId);
    if (!row) return err(404, `crate entry not found: ${entryId}`);
    // A record since deleted from the library has no release to address it by; only the desktop cleans that up.
    if (!row.releaseId) return NEEDS_MAC;
    return {
      kind: 'edits', bodies: [{ type: 'crate.remove', playlistId: id, releaseId: row.releaseId }],
      respond: (d, r) => ({ status: 200, body: { removedTracks: dataOf<{ removedTracks: number }>(r)?.removedTracks ?? 0, trackCount: trackCount(d, id) } }),
    };
  }

  // Findings: only the decisions that change nothing on disk can be settled away from the Mac.
  if ((g = m(/^\/api\/attention\/([^/]+)$/)) && method === 'POST') {
    const action = json?.type;
    if (!(DECISION_SETTLES as readonly unknown[]).includes(action)) return NEEDS_MAC;
    return {
      kind: 'edits', bodies: [{ type: 'finding.settle', findingId: g[1], action }],
      respond: () => ({ status: 200, body: { ok: true, synced: false, notTrashed: [] } }),
      missingStatus: 400,
    };
  }
  return null;
}
