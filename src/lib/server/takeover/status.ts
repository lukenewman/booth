import type { Database } from 'bun:sqlite';
import { unitFilter } from './engine';

/** What the takeover panel and a release's detail show. */
export interface TakeoverStatus {
  running: { runId: string; sample: boolean; releasesTotal: number; releasesDone: number; bytesTotal: number; bytesDone: number } | null;
  lastRun: { runId: string; state: string; finishedAt: string | null; done: number; failed: { releaseId: string; title: string; error: string }[]; error: string | null } | null;
  /** A stopped run with releases left to do. */
  resumable: { runId: string; pending: number } | null;
  /**
   * Releases, and loose tracks (`track:<id>`, `loose`), Booth manages, newest
   * first: its copies of originals, or files that came in through the drop
   * folder (`copies` < `files`; those have no original to go back to).
   */
  owned: { releaseId: string; title: string; artist: string; files: number; copies: number; loose?: true }[];
}

/**
 * A file Booth manages: a copy it made of an original, or a file the drop
 * folder filed into Booth's folder (Booth's own, with no original).
 */
export const BOOTHS = `(c.copy_of IS NOT NULL OR c.ownership = 'booth')`;

export function takeoverStatus(db: Database): TakeoverStatus {
  const run = db.prepare(`SELECT * FROM takeover_run ORDER BY started_at DESC, rowid DESC LIMIT 1`).get() as
    | { id: string; state: string; sample: number; releases_total: number; releases_done: number; bytes_total: number; bytes_done: number; finished_at: string | null; error: string | null }
    | null;
  const status: TakeoverStatus = { running: null, lastRun: null, resumable: resumableRun(db), owned: [] };
  if (run?.state === 'running') {
    status.running = { runId: run.id, sample: run.sample === 1, releasesTotal: run.releases_total, releasesDone: run.releases_done, bytesTotal: run.bytes_total, bytesDone: run.bytes_done };
  } else if (run) {
    const failed = db
      .prepare(`SELECT tr.release_id AS releaseId, COALESCE(r.title, tr.release_id) AS title, tr.error FROM takeover_release tr LEFT JOIN release r ON r.id = tr.release_id WHERE tr.run_id = ? AND tr.state = 'failed'`)
      .all(run.id) as { releaseId: string; title: string; error: string }[];
    const done = (db.prepare(`SELECT COUNT(*) AS n FROM takeover_release WHERE run_id = ? AND state = 'done'`).get(run.id) as { n: number }).n;
    status.lastRun = { runId: run.id, state: run.state, finishedAt: run.finished_at, done, failed, error: run.error };
  }
  const owned = db
    .prepare(
      `SELECT r.id AS releaseId, r.title, a.name AS artist, COUNT(*) AS files, COUNT(c.copy_of) AS copies, MAX(c.first_seen_at) AS at
         FROM audio_file c
         JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = c.id
         JOIN track t ON t.id = sl.entity_id
         JOIN release r ON r.id = t.release_id
         JOIN artist a ON a.id = r.artist_id
        WHERE ${BOOTHS}
        GROUP BY r.id
       UNION ALL
       -- A managed track with no release is its own unit.
       SELECT 'track:' || t.id, t.title, a.name, 1, COUNT(c.copy_of), c.first_seen_at
         FROM audio_file c
         JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = c.id
         JOIN track t ON t.id = sl.entity_id
         JOIN artist a ON a.id = t.artist_id
        WHERE ${BOOTHS} AND t.release_id IS NULL
        GROUP BY t.id
        ORDER BY at DESC`,
    )
    .all() as (TakeoverStatus['owned'][number] & { at: string })[];
  status.owned = owned.map(({ at: _at, ...o }) => (o.releaseId.startsWith('track:') ? { ...o, loose: true as const } : o));
  return status;
}

/**
 * One release: how many of its files Booth manages (`owned`), how many of
 * those are copies of an original (`copies`; the rest came in through the drop
 * folder), how many are read in place, and where those live.
 */
export function releaseTakeoverState(db: Database, releaseId: string): { owned: number; copies: number; inPlace: number; missing: number; linkedAt: string[] } {
  const [where, param] = unitFilter(releaseId);
  const rows = db
    .prepare(
      `SELECT ${BOOTHS} AS owned, c.copy_of IS NOT NULL AS copy, c.present, c.path
         FROM track t
         JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id
         JOIN audio_file c ON c.id = sl.external_id
        WHERE ${where}`,
    )
    .all(param) as { owned: number; copy: number; present: number; path: string }[];
  const folders = (db.prepare(`SELECT path FROM folder_source`).all() as { path: string }[]).map((r) => r.path);
  return {
    owned: rows.filter((r) => r.owned).length,
    copies: rows.filter((r) => r.copy).length,
    inPlace: rows.filter((r) => !r.owned).length,
    missing: rows.filter((r) => !r.owned && !r.present).length,
    linkedAt: linkedPlaces(rows.filter((r) => !r.owned).map((r) => r.path), folders),
  };
}

/**
 * Where files Booth reads in place live, once each in order: "iTunes" for
 * Music.app's media folder, else the closest folder source, else the file's
 * own folder.
 */
export function linkedPlaces(paths: string[], folders: string[]): string[] {
  const byDepth = [...folders].map((f) => f.replace(/\/+$/, '')).sort((a, b) => b.length - a.length);
  const out: string[] = [];
  for (const p of paths) {
    const place = /\/Media(?:\.localized)?\/Music\//.test(p)
      ? 'iTunes'
      : (byDepth.find((f) => p.startsWith(f + '/')) ?? p.slice(0, p.lastIndexOf('/')));
    if (!out.includes(place)) out.push(place);
  }
  return out;
}

/** Music.app's media folder, from where its files are (…/Media(.localized)), or null. */
export function musicAppMediaFolder(db: Database): string | null {
  const row = db.prepare(`SELECT path FROM audio_file WHERE path LIKE '%/Media%/Music/%' LIMIT 1`).get() as { path: string } | null;
  const m = row && /^(.*\/Media(?:\.localized)?)\/Music\//.exec(row.path);
  return m ? m[1] : null;
}

/** The newest run that stopped with releases still to do (Stop, or no space left): it can be carried on. */
export function resumableRun(db: Database): { runId: string; pending: number } | null {
  const row = db
    .prepare(
      `SELECT r.id AS runId, COUNT(*) AS pending FROM takeover_run r
         JOIN takeover_release tr ON tr.run_id = r.id AND tr.state = 'pending'
        WHERE r.state IN ('stopped', 'failed')
        GROUP BY r.id ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1`,
    )
    .get() as { runId: string; pending: number } | null;
  return row;
}
