// A small made-up library behind the fake server (dev only, BOO-205): enough of Browse, a playlist,
// a gig, a stick and Settings for the real shell to draw them. Made-up names, no covers.
import type { FirstRunView } from '$lib/firstRun';
import type { HubSummary } from '$lib/hub';
import type { PlaylistDetail, PlaylistSummary, PlaylistTrack } from '$lib/stores/playlists.svelte';

const RELEASES = [
  { title: 'Test Pressing One', artist: 'Sandbox Ensemble', year: 2021, from: 'local', tracks: ['Warm Up', 'Peak Hour', 'Last Call'] },
  { title: 'Dubplate Sessions', artist: 'Fixture Sound System', year: 2019, from: 'local', tracks: ['Low End Theory', 'Steppers'] },
  { title: 'Back Room EP', artist: 'Moodswing Collective', year: 2016, from: 'local', tracks: ['Back Room', 'Side Door'] },
  { title: 'Static Rooms', artist: 'Dept. of Noise', year: 2012, from: 'local', tracks: ['Iron Lung', 'Hum'] },
  { title: 'Paper Lanterns', artist: 'Night Bus Trio', year: 1998, from: 'discogs', tracks: ['Paper Lanterns', 'Lanterns Dub'] },
  { title: 'Slow Tide', artist: 'Harbor Lights', year: 2004, from: 'discogs', tracks: ['Slow Tide', 'Undertow'] },
  { title: 'Second Shift', artist: 'Example Workers', year: 1994, from: 'discogs', tracks: ['Second Shift', 'Clocking Off'] },
  { title: 'Glasshouse', artist: 'Mira Placeholder', year: 2009, from: 'discogs', tracks: ['Glasshouse', 'Condensation'] },
].map((r, n) => ({ ...r, id: `r${n + 1}`, artist_id: `a${n + 1}`, tracks: r.tracks.map((title, i) => ({ title, id: `r${n + 1}t${i + 1}`, position: String(i + 1), duration_ms: 240_000 + i * 35_000 })) }));
type Release = (typeof RELEASES)[number];

const STICK = { id: 'stick1', name: 'CLUB USB' };
const VOLUME = { mountPoint: '/Volumes/CLUB USB', name: STICK.name, uuid: 'made-up', fsType: 'exfat', totalBytes: 64e9, freeBytes: 60e9, stickId: STICK.id as string | null, hasRekordboxExport: false };

export interface FakeLibrary {
  /** The answer's body, or undefined for a path this knows nothing about. */
  answer: (method: string, url: URL, body: Record<string, unknown>) => unknown;
  addPlaylist: (name: string, trackCount?: number) => void;
}

/** `furnished`: already has a playlist, a gig and a stick, for the gallery; otherwise only a new drive is plugged in. */
export function createFakeLibrary(view: () => FirstRunView, furnished: boolean): FakeLibrary {
  const playlists: { summary: PlaylistSummary; trackIds: string[] }[] = [];
  let made = 0;
  function add(name: string, o: { targetMinutes?: number | null; trackCount?: number; trackIds?: string[] } = {}) {
    const trackIds = o.trackIds ?? [];
    const targetMinutes = o.targetMinutes ?? null;
    const summary = { id: `p${++made}`, name, trackCount: o.trackCount ?? trackIds.length, coverUrl: null, mosaic: [], isGig: targetMinutes !== null, targetMinutes, rule: null, folderId: null } as PlaylistSummary;
    playlists.push({ summary, trackIds });
    return summary;
  }
  if (furnished) {
    add('Warm-up', { trackIds: ['r1t1', 'r3t1', 'r5t2'] });
    add('Friday', { targetMinutes: 90 });
  }

  /** What has landed. Once everything has, both kinds show. */
  function releases(): Release[] {
    const v = view();
    if (!v.releases && !v.tracks) return [];
    if (!v.sources.length) return RELEASES;
    const landed = (local: boolean) => v.sources.some((s) => s.items > 0 && (s.kind !== 'discogs') === local);
    return RELEASES.filter((r) => landed(r.from === 'local'));
  }
  const releaseRow = (r: Release) => ({ id: r.id, title: r.title, artist: r.artist, artist_id: r.artist_id, year: r.year, country: null, label: null, catno: null, thumb_url: null, cover_url: null, cover_override: null, vetted_at: null, sources: [r.from], starredCount: 0, styles: [] });
  const trackRow = (r: Release, t: Release['tracks'][number]): PlaylistTrack => ({ ...t, artist: r.artist, artist_id: r.artist_id, album: r.title, release_id: r.id, thumb_url: null, starred_at: null, note: null, sources: [r.from], canPlay: false, missing: false, bpm: null });
  const allTracks = () => RELEASES.flatMap((r) => r.tracks.map((t) => trackRow(r, t)));
  const source = (from: string) => [{ source: from, external_id: 'made-up', external_url: null, match_method: 'first_seen' }];

  function list(what: string, q: URLSearchParams): { items: unknown[]; total: number; hasMore: boolean } {
    const nothing = { items: [], total: 0, hasMore: false };
    if (q.get('starred') || (q.get('untagged') && what !== 'releases')) return nothing;
    const term = (q.get('q') ?? '').toLowerCase();
    const limit = Number(q.get('limit') ?? 50);
    const here = releases();
    const v = view();
    const [rows, all]: [{ title?: string; name?: string; artist?: string }[], number] =
      what === 'releases' ? [here.map(releaseRow), v.releases]
      : what === 'tracks' ? [here.flatMap((r) => r.tracks.map((t) => trackRow(r, t))), v.tracks]
      : [here.map((r) => ({ id: r.artist_id, name: r.artist, releaseCount: 1, trackCount: r.tracks.length, sources: [r.from], albums: [r.title] })), here.length];
    const found = rows.filter((r) => !term || `${r.title ?? ''} ${r.name ?? ''} ${r.artist ?? ''}`.toLowerCase().includes(term));
    const untagged = !!q.get('untagged');
    const items = untagged ? found.slice(0, 3) : found;
    return { items: items.slice(0, limit), total: term || untagged ? items.length : all, hasMore: false };
  }

  function playlist(p: (typeof playlists)[number]): PlaylistDetail {
    const tracks = p.trackIds.flatMap((id) => allTracks().find((t) => t.id === id) ?? []);
    const entries = tracks.map((t) => ({ entryId: `e-${t.id}`, sectionId: 'unsorted', track: t, snapshot: { artist: t.artist, title: t.title, album: t.album, position: t.position } }));
    return { ...p.summary, folderPath: [], vinylOnly: false, tracks, sections: [{ id: 'unsorted', name: 'Unsorted', isUnsorted: true, entries }], crate: [] } as PlaylistDetail;
  }

  function hub(): HubSummary {
    const v = view();
    const has = (kind: string) => v.sources.some((s) => s.kind === kind);
    const at = v.sources.some((s) => s.state !== 'working') ? new Date().toISOString() : null;
    return {
      sources: {
        appleMusic: has('itunes'), rekordbox: false, discogs: { connected: has('discogs'), lastSyncedAt: has('discogs') ? at : null }, bandcamp: false,
        folders: v.sources.filter((s) => s.kind === 'folder').map((s) => ({ id: s.id, path: s.name, online: true })),
        localLastSyncedAt: at, rekordboxImportedAt: null, rekordboxExportedAt: null, rekordboxImport: null, anyConnected: v.sources.length > 0,
      },
      attention: [],
      files: { releases: v.releases, managed: 0, handedOver: 0, keptOriginals: 0 },
      drop: { path: '~/Music/Booth/Add to Library', lastCheckedAt: null, waiting: 0, stuck: [], syncing: false, lastImport: null, recent: [] },
      storage: { path: '~/Music/Booth', chosen: false, hasFiles: false, releases: 0, bytes: 0 },
      hasLibrary: v.releases > 0 || v.tracks > 0,
    } as HubSummary;
  }

  function stickPage() {
    return {
      stick: { ...STICK, selection: { folderIds: [], playlistIds: [] }, lastSyncedAt: null },
      mounted: VOLUME,
      library: { folders: [], playlists: playlists.map(({ summary: p }) => ({ id: p.id, name: p.name, folderId: null, isSmart: false })) },
      preview: { add: 0, remove: 0, recopy: 0, reanalyse: 0, rekey: 0, conversions: 0, bytesToCopy: 0, bytesFreed: 0, skipped: [], empty: [], tracks: 0, freeBytes: VOLUME.freeBytes, totalBytes: VOLUME.totalBytes, boothBytes: 0, needsTakeover: false, rekordboxRunning: false, tooBig: [], unanalysed: 0, analysisActive: false, rekordboxLeftovers: null },
      behind: 0, job: null, prep: { total: 0, needs: 0, tracks: [] },
    };
  }

  function answer(method: string, url: URL, body: Record<string, unknown>): unknown {
    const [, , area, what, id, more] = url.pathname.split('/'); // '', 'api', …
    if (method === 'GET') {
      if (area === 'library') {
        if (what === 'hub') return hub();
        if (what === 'membership') return { externalIds: [] };
        if (what === 'releases' && id) {
          const r = RELEASES.find((x) => x.id === id);
          return r && { release: releaseRow(r), sources: source(r.from), facets: [], genres: [], styles: [], genreOrigin: null, tracks: r.tracks.map((t) => ({ ...trackRow(r, t), rekordbox: null, key: null })) };
        }
        if (what === 'tracks' && id && id !== 'ids') {
          const r = RELEASES.find((x) => x.tracks.some((t) => t.id === id));
          const t = r?.tracks.find((x) => x.id === id);
          return r && t && { track: { ...trackRow(r, t), tapped_bpm: null }, sources: source(r.from), facets: [], release: releaseRow(r), bpm: null, key: null };
        }
        if (what === 'artists' && id) {
          const r = RELEASES.find((x) => x.artist_id === id);
          return r && { artist: { id, name: r.artist }, sources: source(r.from), facets: [], releases: [releaseRow(r)], trackCount: r.tracks.length };
        }
        if (!id && (what === 'releases' || what === 'tracks' || what === 'artists')) return list(what, url.searchParams);
      }
      if (area === 'playlists') {
        if (!what) return { items: playlists.map((p) => p.summary), folders: [] };
        const p = playlists.find((x) => x.summary.id === what);
        if (p && !id) return playlist(p);
      }
      if (area === 'sticks') {
        if (!what) return { sticks: furnished ? [{ ...STICK, mounted: VOLUME, behind: 0, lastSyncedAt: null, job: null }] : [], volumes: furnished ? [] : [{ ...VOLUME, stickId: null }] };
        if (what === 'for-playlist') return { sticks: [] };
        if (what === STICK.id) return id === 'sync' ? { job: null } : stickPage();
      }
      if (area === 'sources' && !what) {
        const row = (sid: string, name: string) => ({ id: sid, name, contributes: ['release', 'track'], isStub: false, count: view().releases, lastSyncedAt: null, lastSummary: null });
        return [row('discogs', 'Discogs'), row('local', 'Local')];
      }
      if (area === 'attention') return url.searchParams.has('count') ? { open: 0 } : { open: 0, findings: [], left: [] };
      if (area === 'genres') return { genres: ['Electronic', 'Funk / Soul', 'Jazz'], styles: [] };
      if (area === 'backup') return { destinations: [], lastBackupAt: null, daysSince: null, releasesNotBackedUp: 0, running: false, restore: { missing: { files: 0, releases: 0, bytes: 0 }, last: null } };
      if (area === 'analysis') return what === 'failures' ? { groups: [] } : { total: 0, done: 0, running: 0, mode: 'normal', fastWorkers: 6, maxWorkers: 6, scope: 'requested', onBattery: false, batteryOverride: false, gridsSupported: true, model: 'ready', modelError: null, analysed: 0, library: view().tracks, failed: 0, ffmpeg: true };
    }
    if (method === 'POST' && area === 'playlists' && !what) {
      return add(String(body.name ?? ''), { targetMinutes: typeof body.targetMinutes === 'number' ? body.targetMinutes : null });
    }
    if (method === 'POST' && area === 'playlists' && id === 'tracks' && !more) {
      const p = playlists.find((x) => x.summary.id === what);
      const track = String(body.trackId ?? '');
      if (!p) return undefined;
      const added = !p.trackIds.includes(track);
      if (added) { p.trackIds.push(track); p.summary = { ...p.summary, trackCount: p.summary.trackCount + 1 }; }
      return { added, sectionName: 'Unsorted', trackCount: p.summary.trackCount };
    }
    return undefined;
  }
  return { answer, addPlaylist: (name, trackCount) => void add(name, { trackCount }) };
}
