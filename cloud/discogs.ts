import type { Database } from 'bun:sqlite';
import {
  discogsFailure, discogsRelease, discogsReleaseMedia, discogsRemoveFailure, discogsSearch, type DiscogsResult,
} from '../src/lib/server/api/discogs';
import type { DiscogsEdit } from '../src/lib/server/edits/types';
import { createDiscogsClient } from '../src/lib/server/sources/discogs/client';

/**
 * Discogs from Booth Cloud, with the cloud's own token: search, release detail
 * and photos through the handlers the desktop's routes share, and collection
 * add/remove at the desktop's paths and response shapes.
 *
 * Add and remove call Discogs and nothing else: the cloud writes no library
 * rows. Each success hands back a `discogs.changed` edit for the server to log,
 * so the Mac's next pull runs a Discogs sync and the change arrives with the
 * next snapshot. Nothing is handed back when Discogs refuses.
 */

/** Every path served here; with no token configured, they all need the Mac. */
export const DISCOGS_PATHS = /^\/api\/(discogs\/(search|releases\/[^/]+|collection\/(add|remove))|sources\/discogs\/releases\/[^/]+\/media)$/;

/** The folder adds go to: Uncategorized, as the desktop's default. */
const FOLDER_ID = '1';

export interface DiscogsAnswer {
  result: DiscogsResult;
  /** To log, from the device that asked, once Discogs has agreed. */
  change?: DiscogsEdit;
}

const bad = (message: string): DiscogsAnswer => ({ result: { status: 400, body: { message } } });

function decode(raw: string): string | null {
  try { return decodeURIComponent(raw); } catch { return null; }
}

export function cloudDiscogs(opts: { token: string; fetch?: typeof fetch }) {
  const client = createDiscogsClient({ token: opts.token, fetch: opts.fetch });
  let username: string | null = null;

  async function collectionPath(releaseId: number): Promise<string> {
    username ??= ((await client.get('/oauth/identity')) as { username: string }).username;
    return `/users/${encodeURIComponent(username)}/collection/folders/${FOLDER_ID}/releases/${releaseId}`;
  }

  async function add(b: any): Promise<DiscogsAnswer> {
    if (b === null) return bad('Invalid JSON body');
    const releaseId = b?.releaseId;
    if (typeof releaseId !== 'number') return bad('releaseId (number) required');
    if (typeof b.title !== 'string' || typeof b.artist !== 'string') return bad('title and artist (strings) required');
    try {
      const data = (await client.post(await collectionPath(releaseId))) as { instance_id: number };
      return {
        result: { status: 200, body: { releaseId, instanceId: Number(data.instance_id) } },
        change: { type: 'discogs.changed', discogsReleaseId: releaseId, change: 'add' },
      };
    } catch (e) {
      return { result: discogsFailure(e) };
    }
  }

  /**
   * The instance to remove: the one the request names (undoing an add made
   * this session, which the cloud's copy may not have yet), else the first the
   * library knows for the release, as the desktop route finds it.
   */
  async function remove(db: Database, b: any): Promise<DiscogsAnswer> {
    if (b === null) return bad('Invalid JSON body');
    const releaseId = b?.releaseId;
    if (typeof releaseId !== 'number') return bad('releaseId (number) required');
    let instanceId: number | undefined = typeof b.instanceId === 'number' ? b.instanceId : undefined;
    if (instanceId == null) {
      const link = db
        .prepare(`SELECT entity_id FROM source_link WHERE entity_kind='release' AND source='discogs' AND external_id=?`)
        .get(String(releaseId)) as { entity_id: string } | undefined;
      if (!link) return { result: { status: 404, body: { message: 'release not in local DB' } } };
      const facet = db
        .prepare(`SELECT value FROM source_facets WHERE entity_kind='release' AND entity_id=? AND source='discogs' AND key='instanceIds'`)
        .get(link.entity_id) as { value: string } | undefined;
      const ids = facet ? (JSON.parse(facet.value) as number[]) : [];
      if (ids.length > 0) instanceId = ids[0];
    }
    if (typeof instanceId !== 'number') {
      return { result: { status: 409, body: { message: 'no Discogs instance_id known for this release; trigger a Discogs sync to refresh and try again' } } };
    }
    try {
      await client.del(`${await collectionPath(releaseId)}/instances/${instanceId}`);
      return {
        result: { status: 200, body: { ok: true } },
        change: { type: 'discogs.changed', discogsReleaseId: releaseId, change: 'remove' },
      };
    } catch (e) {
      return { result: discogsRemoveFailure(e) };
    }
  }

  return {
    /** The answer for one of DISCOGS_PATHS, or null when the method doesn't fit. `body` is the parsed JSON (null if it isn't). */
    async route(method: string, path: string, url: URL, db: Database, body: unknown): Promise<DiscogsAnswer | null> {
      let g: RegExpMatchArray | null;
      if (method === 'GET' && path === '/api/discogs/search') return { result: await discogsSearch(client, url) };
      if (method === 'GET' && (g = path.match(/^\/api\/discogs\/releases\/([^/]+)$/))) {
        const id = decode(g[1]);
        return id ? { result: await discogsRelease(client, id) } : bad('Invalid id');
      }
      if (method === 'GET' && (g = path.match(/^\/api\/sources\/discogs\/releases\/([^/]+)\/media$/))) {
        const id = decode(g[1]);
        return id ? { result: await discogsReleaseMedia(client, db, id) } : bad('Invalid id');
      }
      if (method === 'POST' && path === '/api/discogs/collection/add') return add(body);
      if (method === 'DELETE' && path === '/api/discogs/collection/remove') return remove(db, body);
      return null;
    },
  };
}

export type CloudDiscogs = ReturnType<typeof cloudDiscogs>;
