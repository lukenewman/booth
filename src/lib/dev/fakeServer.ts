// A made-up Booth server for the first-run gallery and pretend run (dev only, BOO-205). It answers
// what the first run's screens ask, with each source behaving as chosen, and nothing it's asked
// reaches the real one. What a source is doing comes from the same rules the real server uses.
import { arrivalState, canContinue, NOTE_KEYS, type ArrivingSource, type FirstRunView, type NoteKey, type SourceChoice } from '$lib/firstRun';
import type { ImportState, TracksPreview } from '$lib/rekordboxImport';
import type { UsageView } from '$lib/server/usage/sharing';
import { reportText } from '$lib/usageReport';
import type { FeedbackProblem, FeedbackView } from '$lib/feedback';
import type { LoginStatus } from '$lib/server/sources/discogs/login';
import { createFakeLibrary } from './fakeLibrary';

export type Behaviour = 'works' | 'slow' | 'empty' | 'blocked' | 'fails';
export interface FakeOptions {
  itunes: Behaviour;
  rekordbox: Behaviour;
  folder: Behaviour;
  discogs: Behaviour;
  /** Pins /api/first-run to this view, for a gallery state. */
  view?: FirstRunView;
  /** The library already has a playlist, a gig and a stick. */
  furnished?: boolean;
  now?: () => number;
}

/** What each source brings in once it lands. */
const BRINGS: Record<SourceChoice, { items: number; tracks: number; releases: number }> = {
  itunes: { items: 12_400, tracks: 12_400, releases: 1_515 },
  rekordbox: { items: 4_310, tracks: 4_310, releases: 902 },
  folder: { items: 840, tracks: 840, releases: 96 },
  discogs: { items: 312, tracks: 2_870, releases: 312 },
};
const FAILS_WITH: Record<SourceChoice, string> = {
  itunes: 'The library file couldn’t be read.',
  rekordbox: 'The tracks didn’t come in.',
  folder: 'The disk stopped answering.',
  discogs: 'Discogs didn’t answer (503).',
};
const seconds = (b: Behaviour) => (b === 'slow' ? 25 : 2);

const none = { open: 0, raised: 0, settled: 0 };
const USAGE_REPORT = reportText({
  v: 1, id: '00000000-0000-4000-8000-000000000000', booth: '0.0.0', macos: '15.2', chip: 'apple', week: { from: '2026-12-12', to: '2026-12-19' },
  library: { tracks: 12_000, releases: 1_500, playlists: 24, withFile: 12_000, managed: 0, leftInPlace: 12_000 },
  sources: { itunes: 'day', discogs: 'day', rekordbox: null, bandcamp: null, folders: null },
  attention: { missing: { open: 9, raised: 9, settled: 0 }, duplicate: none, unsupported: none, takeover: none },
  analysis: { scope: 'requested', speed: 'normal', fastOnBattery: false, files: 37, typicalSeconds: 8.1, slowestSeconds: 21 },
  backups: { folders: 1, runs: [{ kind: 'folder', took: '15-60m', moved: '100GB+' }] },
  sticks: { count: 1, syncs: [{ took: '5-15m', tracks: '51-200' }] },
});

const PLAYLISTS = [
  { sourceId: 'F1', name: 'Gigs', parentId: null, kind: 'folder', count: 0 },
  { sourceId: 'P1', name: 'Warm-up', parentId: 'F1', kind: 'plain', count: 42 },
  { sourceId: 'P2', name: 'Closing set', parentId: 'F1', kind: 'plain', count: 18 },
  { sourceId: 'P3', name: 'Sunday mornings', parentId: null, kind: 'plain', count: 96 },
  { sourceId: 'P4', name: 'Recently added', parentId: null, kind: 'smart', count: 250 },
].map((p) => ({ ...p, importedAt: null, stillInBooth: false }));

interface Source { id: string; kind: SourceChoice; name: string; syncedFrom: number }

/** A stand-in for window.fetch. Never calls the real one: a path it doesn't know is logged and answered {}. */
export function createFakeServer(o: FakeOptions): typeof fetch {
  const now = o.now ?? Date.now;
  const sources: Source[] = [];
  const seen = new Set<NoteKey>();
  let finished = false;
  let shares: UsageView['choice'] = null;

  /** The made-up Discogs login: approved by itself 2 s after it's asked for. */
  let login: { since: number; connected: boolean } | null = null;
  function loginStatus(): LoginStatus {
    if (!login) return { state: 'idle' };
    if (!login.connected && now() - login.since >= 2000) {
      login.connected = true;
      connect('discogs', 'discogs', 'Discogs');
    }
    return login.connected ? { state: 'connected', username: 'example_dj' } : { state: 'waiting', authorizeUrl: 'https://www.discogs.com/' };
  }

  /** The export they chose; importing from it is what makes it a source. */
  let rekordboxPath: string | null = null;
  function rekordboxState(): ImportState {
    const s = sources.find((x) => x.kind === 'rekordbox');
    if (!s) return { phase: 'idle' };
    const { items, state } = arriving(s);
    if (state === 'working') return { phase: 'tracks', newTracks: o.rekordbox === 'empty' ? 0 : BRINGS.rekordbox.items };
    if (state === 'failed') return { phase: 'failed', step: 'tracks', message: null };
    return { phase: 'done', newTracks: items, missingFiles: 45, left: 0, playlists: null };
  }

  const landed = (s: Source) => now() - s.syncedFrom >= seconds(o[s.kind]) * 1000;
  const bringsAnything = (s: Source) => landed(s) && (o[s.kind] === 'works' || o[s.kind] === 'slow');

  function arriving(s: Source): ArrivingSource {
    const error = o[s.kind] === 'fails' ? FAILS_WITH[s.kind] : null;
    const items = bringsAnything(s) ? BRINGS[s.kind].items : 0;
    const state = arrivalState({ syncing: !landed(s), lastRun: { error }, read: true, online: s.kind === 'folder' ? true : null, items });
    return { id: s.id, kind: s.kind, name: s.name, state, items, problem: state === 'failed' ? error : null };
  }

  function view(): FirstRunView {
    if (o.view) return o.view;
    const total = (what: 'tracks' | 'releases') => sources.filter(bringsAnything).reduce((n, s) => n + BRINGS[s.kind][what], 0);
    const v = { releases: total('releases'), tracks: total('tracks'), sources: sources.map(arriving) };
    const step = finished ? 'done' : sources.length ? 'coming-in' : 'question';
    return { step, ...v, canContinue: canContinue(v), notes: NOTE_KEYS.filter((k) => !seen.has(k)), askUsage: step !== 'question' && shares === null };
  }

  const library = createFakeLibrary(view, !!o.furnished);

  const connect = (kind: SourceChoice, id: string, name: string) => {
    const there = sources.find((s) => s.id === id);
    if (there) there.syncedFrom = now();
    else sources.push({ id, kind, name, syncedFrom: now() });
  };
  /** Starts the sources' syncs again, and answers once they're through, as the real endpoint does. */
  async function sync(kinds: SourceChoice[]): Promise<Response> {
    const which = sources.filter((s) => kinds.includes(s.kind));
    for (const s of which) if (landed(s)) s.syncedFrom = now();
    const longest = Math.max(0, ...which.map((s) => seconds(o[s.kind])));
    await new Promise((r) => setTimeout(r, longest * 1000));
    return which.some((s) => o[s.kind] === 'fails') ? json({ error: 'sync failed' }, 500) : json({});
  }

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://booth.invalid');
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const body = readBody(init?.body);
    switch (`${method} ${url.pathname}`) {
      case 'GET /api/first-run':
        return json(view());
      case 'POST /api/first-run':
        if (body.action === 'finish') {
          if (!view().canContinue) return json({ error: 'not_ready' }, 409);
          finished = true;
          shares ??= 'no';
        } else if (NOTE_KEYS.includes(body.dismiss as NoteKey)) seen.add(body.dismiss as NoteKey);
        else return json({ error: 'unknown_request' }, 400);
        return json(view());

      case 'GET /api/usage':
        return json({ choice: shares, sends: true, text: USAGE_REPORT } satisfies UsageView);
      case 'POST /api/usage':
        if (typeof body.share !== 'boolean') return json({ error: 'unknown_request' }, 400);
        shares = body.share ? 'yes' : 'no';
        return json({ choice: shares, sends: true, text: USAGE_REPORT } satisfies UsageView);

      case 'GET /api/feedback':
        return json({ sends: true, attached: 'State:\nbooth: made up\n\nLog, newest last:\nempty' } satisfies FeedbackView);
      case 'POST /api/feedback':
        return json({ problem: null } satisfies { problem: FeedbackProblem | null });

      case 'GET /api/setup/music':
        return json(sources.some((s) => s.kind === 'itunes')
          ? { status: 'connected', path: '~/.booth/music-library.xml', live: true, liveAvailable: true }
          : { status: 'not_connected', nudgeDismissed: false, canChooseFile: true, liveAvailable: true });
      case 'POST /api/setup/music':
        if (o.itunes === 'blocked') return json({ problem: 'no_permission', path: '~/Music/Music/Library.xml' }, 400);
        connect('itunes', 'itunes', 'iTunes');
        return json({ path: '~/.booth/music-library.xml', trackCount: o.itunes === 'empty' ? 0 : BRINGS.itunes.items, modifiedAt: new Date(now()).toISOString(), live: true });
      case 'GET /api/setup/music/scope':
        return json({ kind: 'library' });
      case 'PUT /api/setup/music/scope': {
        const picked = PLAYLISTS.filter((p) => (body.ids as string[] | undefined)?.includes(p.sourceId));
        return json({ kind: body.kind, ids: body.ids ?? [], trackCount: picked.length ? picked.reduce((n, p) => n + p.count, 0) : undefined });
      }
      case 'POST /api/setup/music/choose':
        return json({ path: '~/Music/Music/Library.xml' });

      case 'GET /api/playlists/import/music':
        return json({ items: o.itunes === 'empty' ? [] : PLAYLISTS });
      case 'POST /api/playlists/import/music': {
        const picked = PLAYLISTS.filter((p) => (body.pick as string[] | undefined)?.includes(p.sourceId));
        for (const p of picked) library.addPlaylist(p.name, p.count);
        const entries = picked.reduce((n, p) => n + p.count, 0);
        // As the real import does: an entry whose track hasn't come in yet is kept as missing.
        const itunes = sources.find((s) => s.kind === 'itunes');
        const tracksIn = !!o.view || (!!itunes && bringsAnything(itunes));
        return json({ playlists: picked.length, folders: 0, tracks: tracksIn ? entries : 0, missing: tracksIn ? 0 : entries, duplicates: 0 });
      }

      case 'GET /api/setup/rekordbox':
        return json({ path: rekordboxPath, modifiedAt: rekordboxPath && new Date(now()).toISOString(), last: null, suggested: rekordboxPath ? null : '~/Documents/rekordbox.xml', canChooseFile: true });
      case 'POST /api/setup/rekordbox':
        if (o.rekordbox === 'blocked') return json({ problem: 'missing', path: '~/Documents/rekordbox.xml' }, 400);
        rekordboxPath = String(body.path ?? '~/Documents/rekordbox.xml');
        return json({ path: rekordboxPath, trackCount: BRINGS.rekordbox.items });
      case 'POST /api/setup/rekordbox/choose':
        return json({ path: '~/Documents/rekordbox.xml' });
      case 'GET /api/rekordbox/import':
        if (url.searchParams.get('state')) return json(rekordboxState());
        return json({ matched: 0, cueSets: { added: 0, changed: 0, keptMine: 0, removedIfOff: 0 }, grids: { disagree: 0, compared: 0 }, choices: { grids: false, cues: true, cuesGrid: true }, bring: { kind: 'library' }, hasTracks: false, state: rekordboxState() });
      case 'POST /api/rekordbox/import/preview':
        return json({ newTracks: o.rekordbox === 'empty' ? 0 : BRINGS.rekordbox.items, missingFiles: 45, gone: [], leaving: { tracks: 0, starred: 0, withNotes: 0, inPlaylists: 0, anotherLibrary: false }, olderThanLast: false, modifiedAt: new Date(0).toISOString() } satisfies TracksPreview);
      case 'POST /api/rekordbox/import':
        connect('rekordbox', 'rekordbox', 'rekordbox');
        return json(rekordboxState(), 202);
      case 'GET /api/playlists/import/rekordbox':
        return json({ items: PLAYLISTS.filter((p) => p.kind !== 'smart') });

      case 'GET /api/folders':
        return json({ folders: sources.filter((s) => s.kind === 'folder').map((s) => ({ id: s.id, path: s.name, files: landed(s) ? arriving(s).items : null, online: landed(s) ? true : null })) });
      case 'POST /api/pick-folder':
        return json({ path: sources.some((s) => s.kind === 'folder') ? '/Volumes/Old USB/Music' : '~/Music/Downloads' });
      case 'POST /api/folders': {
        if (o.folder === 'blocked') return json({ error: 'That folder doesn’t exist, or Booth can’t read it.' }, 400);
        const path = String(body.path ?? '');
        connect('folder', `folder:${path}`, path);
        return json({ id: `folder:${path}`, path });
      }

      case 'GET /api/setup/discogs':
        return json(sources.some((s) => s.kind === 'discogs') ? { status: 'ok', username: 'example_dj' } : { status: 'no_token' });
      case 'DELETE /api/setup/discogs': {
        login = null;
        const at = sources.findIndex((s) => s.kind === 'discogs');
        if (at >= 0) sources.splice(at, 1);
        return json({ ok: true });
      }
      case 'POST /api/setup/discogs/login':
        login = o.discogs === 'blocked' ? null : { since: now(), connected: false };
        return json(login ? loginStatus() : { state: 'unreachable' });
      case 'GET /api/setup/discogs/login':
        return json(loginStatus());
      case 'DELETE /api/setup/discogs/login':
        login = null;
        return json({ ok: true });

      case 'POST /api/sources/local/sync':
        return sync(['itunes', 'folder']);
      case 'POST /api/sources/discogs/sync':
        return sync(['discogs']);
      case 'GET /api/cloud/status':
        return json({ configured: false, detached: false });
    }
    const known = library.answer(method, url, body);
    if (known !== undefined) return json(known);
    console.info('[fake server] not sent:', method, url.pathname);
    return json({});
  }) as typeof fetch;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function readBody(body: RequestInit['body']): Record<string, unknown> {
  try {
    return typeof body === 'string' ? (JSON.parse(body) ?? {}) : {};
  } catch {
    return {};
  }
}
