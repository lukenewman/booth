# Playlist folders and Music.app playlist import — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Booth playlists can live in folders, and a person can pick playlists and folders from their Music.app library and import them into Booth once, with tracks matched and missing ones kept.

**Architecture:** Folders are a `playlist_folder` table plus `playlist.folder_id`. They are changed only through new Booth Cloud edits (`folder.create/rename/move/delete`, `playlist.folder`), so the phone, the cloud and the desktop agree, and the playlist log records each playlist's folder path so a restore rebuilds it. A Music.app reader turns the library export's `Playlists` into a source tree; an import engine turns picked items into edits (`playlist.create`, `entry.add`, and a new `entry.addMissing` for tracks Booth doesn't have), records what came from where in `playlist_import`, and undoes itself if it fails. Sources → Local gets an import screen.

**Tech Stack:** SvelteKit + Bun, bun:sqlite, `plist`, verify scripts (`bun verify scripts/verify-*.ts`, in-memory databases).

**Spec:** `docs/superpowers/specs/2026-11-22-playlist-import-design.md`. This plan covers build steps 1 and 2; rekordbox playlists (step 3) get their own plan.

## Global Constraints

- An import only adds. It never edits, renames, reorders or deletes an existing Booth playlist or folder, and never writes to Music.app's files.
- Smart playlists are imported only when ticked, as plain playlists of their current tracks. Smart rules are not translated.
- Every folder and playlist change goes through `applyEdit` (desktop: `applyLocal`), never straight to the tables. Edit kinds may only be added, never tightened (`src/lib/server/edits/validate.ts`).
- Folders and playlists within a level sort by name, case-insensitively, as playlists do today. (Ruling against the spec's "your own order": Booth has no manual playlist order to extend.)
- Deleting a folder moves its playlists and subfolders up one level; it never deletes a playlist. A folder can't move into itself or a descendant.
- Sidebar: one folder tree under Playlists; gigs keep their own section, which can hold folders too. A folder shows in a section when it holds (at any depth) a playlist of that section's kind; an empty folder shows under Playlists.
- Stick export of the folder tree is left to the "Sync to stick" project (the stick writer already models folders). The spec's line about it is moved to that project in Task 9.
- Tests never touch `~/.booth`, never write the real playlist log, never boot a server against the real library. The probe reads `~/Music/Music/Library.xml` read-only and imports into a scratch copy with a fake journal.
- Work on main; commits reference BOO-102; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Importing again after deleting an imported playlist or folder in Booth: nothing comes back unticked; a folder deleted in Booth is recreated rather than crashing on a dead id. → Task 7 test.
2. A Music.app playlist entry for a track with no file (cloud-only, skipped by Booth's library reader) becomes a missing row with its name. → Task 6 and 7 tests.
3. Moving a folder into its own descendant, or a phone edit naming a folder already deleted: refused or "missing", never a cycle or a crash. → Task 2 test.
4. Deleting a folder that holds gigs, smart playlists and nested folders: everything survives one level up, and the log records each playlist's new path. → Task 2 test.
5. An import failing partway leaves no playlists, folders or import records, and the playlist log doesn't keep entries a restore would resurrect. → Task 7 test.

---

### Task 1: Folder storage

**Files:**
- Create: `src/lib/server/db/migrations/030_playlist_folders.sql`
- Create: `src/lib/server/library/playlistFolders.ts`
- Modify: `src/lib/server/library/playlists.ts` (`PlaylistSummary.folderId`, `listPlaylists`, `createPlaylist`)
- Test: `scripts/verify-playlist-folders.ts`

**Interfaces:**
- Produces (in `playlistFolders.ts`): `interface PlaylistFolder { id: string; name: string; parentId: string | null }`; `listFolders(db): PlaylistFolder[]`; `folderExists(db, id): boolean`; `folderPath(db, folderId: string | null): string[]`; `createFolder(db, f: { id: string; name: string; parentId: string | null }): void`; `renameFolder(db, id, name): void`; `isWithin(db, folderId, ancestorId): boolean`; `moveFolder(db, id, parentId: string | null): void`; `deleteFolder(db, id): string[]` (ids of playlists whose path changed); `setPlaylistFolder(db, playlistId, folderId: string | null): void`; `playlistsUnder(db, folderId): string[]`; `ensureFolderPath(db, path: string[]): string | null`. `PlaylistSummary.folderId: string | null`.

- [ ] **Step 1: Write the failing test**

```ts
/**
 * Playlist folders: storage and tree operations. Load-bearing claims:
 *  - folders nest; a playlist sits in one or at the top level;
 *  - a folder can't move into itself or a descendant;
 *  - deleting a folder moves its playlists and subfolders up one level, deleting no playlist;
 *  - ensureFolderPath finds or creates a folder chain by names (restore uses it).
 * Run: bun verify scripts/verify-playlist-folders.ts
 */
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { createPlaylist, listPlaylists } from '../src/lib/server/library/playlists';
import {
  createFolder, deleteFolder, ensureFolderPath, folderPath, isWithin, listFolders, moveFolder, playlistsUnder, renameFolder, setPlaylistFolder,
} from '../src/lib/server/library/playlistFolders';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);

createFolder(db, { id: 'F1', name: 'categories', parentId: null });
createFolder(db, { id: 'F2', name: 'deep', parentId: 'F1' });
const a = createPlaylist(db, 'ambient');
const b = createPlaylist(db, 'jungle / breaks');
const g = createPlaylist(db, 'Club night', 120);
setPlaylistFolder(db, a.id, 'F1');
setPlaylistFolder(db, b.id, 'F2');
setPlaylistFolder(db, g.id, 'F2');
const byId = () => new Map(listPlaylists(db).map((p) => [p.id, p]));
assert(byId().get(a.id)!.folderId === 'F1' && byId().get(b.id)!.folderId === 'F2', 'playlists sit in their folders');
assert(JSON.stringify(folderPath(db, 'F2')) === JSON.stringify(['categories', 'deep']), `path is names from the top, got ${folderPath(db, 'F2')}`);
assert(JSON.stringify(playlistsUnder(db, 'F1').sort()) === JSON.stringify([a.id, b.id, g.id].sort()), 'playlistsUnder looks at every depth');
console.log('ok nesting');

assert(isWithin(db, 'F2', 'F1') && !isWithin(db, 'F1', 'F2'), 'isWithin follows parents');
let err: unknown;
try { moveFolder(db, 'F1', 'F2'); } catch (e) { err = e; }
assert(err instanceof Error, 'a folder can\'t move into its own descendant');
try { moveFolder(db, 'F1', 'F1'); err = null; } catch (e) { err = e; }
assert(err instanceof Error, 'or into itself');
renameFolder(db, 'F2', 'deeper');
assert(folderPath(db, 'F2').at(-1) === 'deeper', 'renamed');
console.log('ok moves and renames');

const changed = deleteFolder(db, 'F1');
const after = byId();
assert(after.size === 3, 'no playlist deleted');
assert(after.get(a.id)!.folderId === null, 'a playlist moves up to the top level');
assert(listFolders(db).find((f) => f.id === 'F2')!.parentId === null && after.get(b.id)!.folderId === 'F2', 'the subfolder moves up, keeping its playlists');
assert(changed.includes(a.id) && changed.includes(b.id) && changed.includes(g.id), `every playlist whose path changed is reported, got ${changed}`);
console.log('ok delete moves things up');

const id = ensureFolderPath(db, ['crates', 'old usb']);
assert(id && JSON.stringify(folderPath(db, id)) === JSON.stringify(['crates', 'old usb']), 'creates a missing chain');
assert(ensureFolderPath(db, ['crates', 'old usb']) === id, 'finds it the second time');
assert(ensureFolderPath(db, []) === null, 'an empty path is the top level');
console.log('ok ensureFolderPath');

console.log('PASS verify-playlist-folders');
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun verify scripts/verify-playlist-folders.ts`
Expected: FAIL — cannot find module `../src/lib/server/library/playlistFolders`.

- [ ] **Step 3: Write the migration**

`src/lib/server/db/migrations/030_playlist_folders.sql`:

```sql
-- Playlist folders, and a record of what was imported from other apps
-- (docs/superpowers/specs/2026-11-22-playlist-import-design.md).
-- A folder nests under an optional parent; a playlist sits in one folder or
-- at the top level. Deleting a folder moves its contents up in code first.
CREATE TABLE playlist_folder (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  parent_id  TEXT REFERENCES playlist_folder(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_playlist_folder_parent ON playlist_folder(parent_id);
ALTER TABLE playlist ADD COLUMN folder_id TEXT REFERENCES playlist_folder(id);

-- What came from where: one row per imported playlist or folder, keyed by the
-- source app and its own id for it. Powers "imported on <date>" and folder reuse.
CREATE TABLE playlist_import (
  source      TEXT NOT NULL,
  source_id   TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('folder', 'playlist')),
  booth_id    TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (source, source_id)
);
```

- [ ] **Step 4: Write `playlistFolders.ts`**

```ts
import type { Database } from 'bun:sqlite';
import { ulid } from 'ulid';

/**
 * Playlist folders: a tree of names that playlists (plain, smart, gigs) sit
 * in. Only the edits layer calls the writers here (folder.* and
 * playlist.folder edits), so every change is journalled and reaches the cloud.
 */
export interface PlaylistFolder { id: string; name: string; parentId: string | null }

export function listFolders(db: Database): PlaylistFolder[] {
  return db.prepare(`SELECT id, name, parent_id AS parentId FROM playlist_folder ORDER BY name COLLATE NOCASE`).all() as PlaylistFolder[];
}

export const folderExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM playlist_folder WHERE id = ?`).get(id);

const parentOf = (db: Database, id: string) =>
  (db.prepare(`SELECT parent_id FROM playlist_folder WHERE id = ?`).get(id) as { parent_id: string | null } | null)?.parent_id ?? null;

/** Names from the top level down to this folder; [] for the top level. */
export function folderPath(db: Database, folderId: string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id && !seen.has(id); id = parentOf(db, id)) {
    seen.add(id);
    const row = db.prepare(`SELECT name FROM playlist_folder WHERE id = ?`).get(id) as { name: string } | null;
    if (!row) break;
    out.unshift(row.name);
  }
  return out;
}

export function createFolder(db: Database, f: { id: string; name: string; parentId: string | null }): void {
  db.prepare(`INSERT INTO playlist_folder (id, name, parent_id) VALUES (?, ?, ?)`).run(f.id, f.name.trim(), f.parentId);
}

export function renameFolder(db: Database, id: string, name: string): void {
  db.prepare(`UPDATE playlist_folder SET name = ? WHERE id = ?`).run(name.trim(), id);
}

/** Is `folderId` the same as, or somewhere under, `ancestorId`? */
export function isWithin(db: Database, folderId: string, ancestorId: string): boolean {
  const seen = new Set<string>();
  for (let id: string | null = folderId; id && !seen.has(id); id = parentOf(db, id)) {
    if (id === ancestorId) return true;
    seen.add(id);
  }
  return false;
}

export function moveFolder(db: Database, id: string, parentId: string | null): void {
  if (parentId && isWithin(db, parentId, id)) throw new Error('a folder can’t go inside itself');
  db.prepare(`UPDATE playlist_folder SET parent_id = ? WHERE id = ?`).run(parentId, id);
}

/** Every playlist in this folder or any folder under it. */
export function playlistsUnder(db: Database, folderId: string): string[] {
  return (db
    .prepare(
      `WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT f.id FROM playlist_folder f JOIN sub ON f.parent_id = sub.id)
       SELECT p.id FROM playlist p JOIN sub ON p.folder_id = sub.id`,
    )
    .all(folderId) as { id: string }[]).map((r) => r.id);
}

/** Its playlists and subfolders move up one level; no playlist is deleted. Returns the playlists whose path changed. */
export function deleteFolder(db: Database, id: string): string[] {
  const changed = playlistsUnder(db, id);
  const parent = parentOf(db, id);
  db.transaction(() => {
    db.prepare(`UPDATE playlist SET folder_id = ? WHERE folder_id = ?`).run(parent, id);
    db.prepare(`UPDATE playlist_folder SET parent_id = ? WHERE parent_id = ?`).run(parent, id);
    db.prepare(`DELETE FROM playlist_folder WHERE id = ?`).run(id);
  })();
  return changed;
}

export function setPlaylistFolder(db: Database, playlistId: string, folderId: string | null): void {
  db.prepare(`UPDATE playlist SET folder_id = ? WHERE id = ?`).run(folderId, playlistId);
}

/** Find, or create, the folder chain with these names (restore rebuilds folders this way). Null for []. */
export function ensureFolderPath(db: Database, path: string[]): string | null {
  let parent: string | null = null;
  for (const name of path) {
    const found = db
      .prepare(`SELECT id FROM playlist_folder WHERE name = ? AND parent_id IS ?`)
      .get(name, parent) as { id: string } | null;
    if (found) { parent = found.id; continue; }
    const id = ulid();
    createFolder(db, { id, name, parentId: parent });
    parent = id;
  }
  return parent;
}
```

- [ ] **Step 5: `folderId` on playlist summaries (`playlists.ts`)**

Add to `PlaylistSummary`: `/** The folder it sits in, or null at the top level. */ folderId: string | null;`. In `listPlaylists`'s query add `playlist.folder_id AS folderId,` after `playlist.rule AS rule,`. In both of `createPlaylist`'s return objects add `folderId: null`.

- [ ] **Step 6: Run test to verify it passes**

Run: `bun verify scripts/verify-playlist-folders.ts`
Expected: `PASS verify-playlist-folders` (four `ok` lines).

- [ ] **Step 7: Run the playlist suites and type check**

Run: `bun verify scripts/verify-playlists.ts && bun verify scripts/verify-gigs.ts && bun verify scripts/verify-smart-playlists.ts && bun check`
Expected: all PASS; 0 errors.

- [ ] **Step 8: Commit**

```bash
git add src/lib/server/db/migrations/030_playlist_folders.sql src/lib/server/library/playlistFolders.ts src/lib/server/library/playlists.ts scripts/verify-playlist-folders.ts
git commit -m "feat(playlists): folders for playlists (BOO-102)"
```

---

### Task 2: Folder edits and the playlist log

**Files:**
- Modify: `src/lib/server/edits/types.ts`, `src/lib/server/edits/validate.ts`, `src/lib/server/edits/facts.ts`, `src/lib/server/edits/apply.ts`, `src/lib/server/edits/playlists.ts`
- Create: `src/lib/server/edits/folders.ts`
- Modify: `src/lib/server/backup/playlistJournal.ts` (`folder` event; `folderPath` in baseline and replay)
- Modify: `src/lib/server/library/playlists.ts` (`PlaylistDetail.folderPath`; `addMissingEntry`)
- Test: `scripts/verify-edit-folders.ts`

**Interfaces:**
- Consumes: Task 1's `playlistFolders.ts`.
- Produces: edit bodies `{ type: 'folder.create'; folderId; name; parentId: string | null }`, `{ type: 'folder.rename'; folderId; name }`, `{ type: 'folder.move'; folderId; parentId: string | null }`, `{ type: 'folder.delete'; folderId }`, `{ type: 'playlist.folder'; playlistId; folderId: string | null }`, `{ type: 'entry.addMissing'; playlistId; entryId; artist; title; album: string | null; position: string | null }`; playlist log body `{ action: 'folder'; path: string[] }`; `ReplayedPlaylist.folderPath?: string[]`; `addMissingEntry(db, playlistId, entryId, snap: TrackSnapshot): void`; `PlaylistDetail.folderPath: string[]`.

- [ ] **Step 1: Write the failing test**

```ts
/**
 * Folder edits through applyEdit, and what the playlist log records. Load-bearing claims:
 *  - create/rename/move/delete and playlist.folder apply with the ids they name;
 *  - a move into a descendant is refused (400); an edit naming a folder that's gone is "missing";
 *  - deleting a folder holding gigs, smart playlists and a subfolder keeps them all, one level up;
 *  - every playlist whose folder path changes gets a `folder` event with its new path, and replay carries it;
 *  - entry.addMissing adds a missing row with the given names, journalled with no track.
 * Run: bun verify scripts/verify-edit-folders.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { validateEditBody } from '../src/lib/server/edits/validate';
import { getPlaylist, listPlaylists } from '../src/lib/server/library/playlists';
import { listFolders } from '../src/lib/server/library/playlistFolders';
import { replayPlaylistEvents } from '../src/lib/server/backup/playlistJournal';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, deps, at, entry } = makeFixture();
const apply = (body: Parameters<typeof entry>[0], n: number, origin = 'desktop') => applyEdit(db, entry(body, at(n), origin), deps);
// The fixture records each log call as { kind, id, body }: body is what the real log would append.
const playlistEvents = () => deps.log.journal.filter((e) => e.kind === 'playlist') as { id: string; at: string; body: { action: string } & Record<string, unknown> }[];
const folderEvents = () => playlistEvents().filter((e) => e.body.action === 'folder').map((e) => ({ playlistId: e.id, path: e.body.path as string[] }));

let r = apply({ type: 'folder.create', folderId: 'F1', name: 'categories', parentId: null }, 1);
assert(r.status === 'applied', `create: ${r.status} ${r.reason}`);
r = apply({ type: 'folder.create', folderId: 'F2', name: 'deep', parentId: 'F1' }, 2);
assert(r.status === 'applied', 'nested create');
r = apply({ type: 'folder.create', folderId: 'F3', name: 'orphan', parentId: 'NOPE' }, 3);
assert(r.status === 'missing', `a missing parent is missing: ${r.status}`);
for (const [id, name, minutes, rule] of [['P1', 'ambient', null, null], ['P2', 'Club', 120, null], ['P3', 'Smart', null, { starred: true }]] as const) {
  apply({ type: 'playlist.create', playlistId: id, unsortedId: `U${id}`, name, targetMinutes: minutes, rule }, 4);
}
r = apply({ type: 'playlist.folder', playlistId: 'P1', folderId: 'F1' }, 5);
assert(r.status === 'applied' && folderEvents().at(-1)!.playlistId === 'P1' && folderEvents().at(-1)!.path.join('/') === 'categories', 'playlist.folder applies and logs the path');
apply({ type: 'playlist.folder', playlistId: 'P2', folderId: 'F2' }, 6);
apply({ type: 'playlist.folder', playlistId: 'P3', folderId: 'F2' }, 7);
r = apply({ type: 'playlist.folder', playlistId: 'P1', folderId: 'NOPE' }, 8);
assert(r.status === 'missing', 'a folder that doesn\'t exist is missing');
console.log('ok create and place');

r = apply({ type: 'folder.move', folderId: 'F1', parentId: 'F2' }, 9);
assert(r.status === 'refused' && r.code === 400, `a move into a descendant is refused: ${r.status} ${r.code}`);
const before = folderEvents().length;
r = apply({ type: 'folder.rename', folderId: 'F2', name: 'deeper' }, 10);
assert(r.status === 'applied', 'rename');
const renamed = folderEvents().slice(before);
assert(renamed.length === 2 && renamed.every((e) => e.path.join('/') === 'categories/deeper'), `each playlist under it logs its new path, got ${JSON.stringify(renamed)}`);
console.log('ok move refusal and rename');

r = apply({ type: 'folder.delete', folderId: 'F1' }, 11);
assert(r.status === 'applied', 'delete');
const ps = new Map(listPlaylists(db).map((p) => [p.id, p]));
assert(ps.size === 3 && ps.get('P1')!.folderId === null && ps.get('P2')!.folderId === 'F2' && ps.get('P3')!.folderId === 'F2', 'everything kept, one level up');
assert(listFolders(db).find((f) => f.id === 'F2')!.parentId === null, 'the subfolder moved up');
const replayed = replayPlaylistEvents(playlistEvents().map((e) => ({ at: e.at, playlistId: e.id, playlistName: '', unsortedId: '', ...e.body })) as never);
assert(replayed.get('P1')!.folderPath!.length === 0 && replayed.get('P2')!.folderPath!.join('/') === 'deeper', `replay carries the paths, got ${JSON.stringify([...replayed.values()].map((p) => [p.name, p.folderPath]))}`);
r = apply({ type: 'folder.rename', folderId: 'F1', name: 'gone' }, 12, 'phone');
assert(r.status === 'missing', 'a phone edit to a deleted folder is missing, not a crash');
console.log('ok delete keeps everything');

r = apply({ type: 'entry.addMissing', playlistId: 'P1', entryId: 'E1', artist: 'Someone', title: 'Cloud only', album: null, position: null }, 13);
assert(r.status === 'applied', `addMissing: ${r.status} ${r.reason}`);
const e = getPlaylist(db, 'P1')!.sections.flatMap((s) => s.entries).find((x) => x.entryId === 'E1')!;
assert(e && e.track === null && e.snapshot.title === 'Cloud only', 'a missing row with the given names');
const logged = playlistEvents().at(-1)!.body as { action: string; trackId: string | null };
assert(logged.action === 'track-add' && logged.trackId === null, 'journalled with no track');
r = apply({ type: 'entry.addMissing', playlistId: 'P3', entryId: 'E2', artist: 'a', title: 'b', album: null, position: null }, 14);
assert(r.status === 'refused' && r.code === 409, 'not on a smart playlist');
console.log('ok missing entries');

for (const body of [
  { type: 'folder.create', folderId: 'X', name: 'n', parentId: null },
  { type: 'folder.move', folderId: 'X', parentId: null },
  { type: 'playlist.folder', playlistId: 'P', folderId: null },
  { type: 'entry.addMissing', playlistId: 'P', entryId: 'E', artist: 'a', title: 't', album: null, position: null },
]) assert(validateEditBody(body).ok, `valid: ${body.type}`);
assert(!validateEditBody({ type: 'folder.create', folderId: 'X', name: 'n' }).ok, 'parentId is required (null for the top level)');
console.log('ok validation');

console.log('PASS verify-edit-folders');
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun verify scripts/verify-edit-folders.ts`
Expected: FAIL (type errors are not checked by bun; the first failing line is `create: refused unknown…` or a thrown error from `applyPlaylist` reading `body.playlistId`).

- [ ] **Step 3: Edit types (`types.ts`)**

Add to `PlaylistEdit`:

```ts
  /** Which folder a playlist sits in; null for the top level. */
  | { type: 'playlist.folder'; playlistId: string; folderId: string | null }
  /** An entry for a track Booth doesn't have (an import): a missing row with these names, reconnected by relink later. */
  | { type: 'entry.addMissing'; playlistId: string; entryId: string; artist: string; title: string; album: string | null; position: string | null }
```

Add a new union and include it in `EditBody`:

```ts
export type FolderEdit =
  | { type: 'folder.create'; folderId: string; name: string; parentId: string | null }
  | { type: 'folder.rename'; folderId: string; name: string }
  | { type: 'folder.move'; folderId: string; parentId: string | null }
  | { type: 'folder.delete'; folderId: string };

export type EditBody = AnnotationEdit | PlaylistEdit | FolderEdit | FindingEdit | DiscogsEdit;
```

- [ ] **Step 4: Validation (`validate.ts`) and fact keys (`facts.ts`)**

Add to `SHAPES`:

```ts
  'playlist.folder': { playlistId: str, folderId: nullable(str) },
  'entry.addMissing': { playlistId: str, entryId: str, artist: text, title: text, album: nullable(text), position: nullable(text) },
  'folder.create': { folderId: str, name: text, parentId: nullable(str) },
  'folder.rename': { folderId: str, name: text },
  'folder.move': { folderId: str, parentId: nullable(str) },
  'folder.delete': { folderId: str },
```

Add to `factKey`'s switch:

```ts
    case 'playlist.folder': return `playlist:${body.playlistId}:folder`;
    case 'entry.addMissing': return `entry:${body.entryId}`;
    case 'folder.create':
    case 'folder.delete': return `folder:${body.folderId}`;
    case 'folder.rename': return `folder:${body.folderId}:name`;
    case 'folder.move': return `folder:${body.folderId}:parent`;
```

- [ ] **Step 5: The playlist log (`playlistJournal.ts`)**

- Add `| { action: 'folder'; path: string[] }` to `PlaylistEventBody`.
- Change `track-add`'s `trackId: string` to `trackId: string | null`.
- Add `folderPath?: string[]` to `ReplayedPlaylist`.
- In `baselineFromDetail` add `folderPath: d.folderPath,`.
- In `replayPlaylistEvents`' switch add `case 'folder': p.folderPath = e.path; break;`.

- [ ] **Step 6: `playlists.ts`: `folderPath` on details, `addMissingEntry`**

In `PlaylistDetail` add `/** Folder names from the top level; [] at the top. */ folderPath: string[];`, and set it in `getPlaylist`'s returned object with `folderPath: folderPath(db, row.folder_id ?? null)`. Select `folder_id` in its playlist query (and type it), importing `folderPath` from `./playlistFolders`. Add:

```ts
/** A row for a track Booth doesn't have: names only, in Unsorted, reconnected by relink once the file is in Booth. */
export function addMissingEntry(db: Database, playlistId: string, entryId: string, snap: TrackSnapshot): void {
  assertNotSmart(db, playlistId);
  const unsorted = unsortedSectionId(db, playlistId);
  db.prepare(
    `INSERT INTO playlist_track (id, playlist_id, section_id, track_id, position, snap_artist, snap_title, snap_album, snap_position)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
  ).run(entryId, playlistId, unsorted, nextPosition(db, 'playlist_track', 'section_id', unsorted), snap.artist, snap.title, snap.album, snap.position);
  touch(db, playlistId);
}
```

- [ ] **Step 7: `edits/folders.ts`**

```ts
import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import { createFolder, deleteFolder, folderExists, folderPath, isWithin, moveFolder, playlistsUnder, renameFolder } from '$lib/server/library/playlistFolders';
import { applied, missing, refused, type ApplyDeps, type ApplyResult } from './result';
import type { FolderEdit } from './types';

type Meta = Required<JournalMeta>;

/** Log the current folder path of every playlist named, so a restore can put each back in its folder. */
export function journalPaths(db: Database, playlistIds: string[], meta: Meta, deps: ApplyDeps): void {
  const folderOf = db.prepare(`SELECT folder_id FROM playlist WHERE id = ?`);
  for (const id of playlistIds) {
    const row = folderOf.get(id) as { folder_id: string | null } | null;
    if (row) deps.journal.playlist(db, id, { action: 'folder', path: folderPath(db, row.folder_id) }, meta);
  }
}

export function applyFolder(db: Database, body: FolderEdit, meta: Meta, deps: ApplyDeps): ApplyResult {
  if (body.type === 'folder.create') {
    if (folderExists(db, body.folderId)) return { status: 'stale', reason: 'folder already exists' };
    if (!body.name.trim()) return refused('name required');
    if (body.parentId && !folderExists(db, body.parentId)) return missing(`folder not found: ${body.parentId}`);
    createFolder(db, body);
    return applied({ id: body.folderId, name: body.name.trim(), parentId: body.parentId });
  }
  if (!folderExists(db, body.folderId)) return missing(`folder not found: ${body.folderId}`);
  switch (body.type) {
    case 'folder.rename': {
      if (!body.name.trim()) return refused('name required');
      renameFolder(db, body.folderId, body.name);
      journalPaths(db, playlistsUnder(db, body.folderId), meta, deps);
      return applied();
    }
    case 'folder.move': {
      if (body.parentId && !folderExists(db, body.parentId)) return missing(`folder not found: ${body.parentId}`);
      if (body.parentId && isWithin(db, body.parentId, body.folderId)) return refused('a folder can’t go inside itself');
      moveFolder(db, body.folderId, body.parentId);
      journalPaths(db, playlistsUnder(db, body.folderId), meta, deps);
      return applied();
    }
    case 'folder.delete': {
      const changed = deleteFolder(db, body.folderId);
      journalPaths(db, changed, meta, deps);
      return applied();
    }
  }
}
```

- [ ] **Step 8: Dispatch (`apply.ts`) and the two playlist cases (`edits/playlists.ts`)**

In `apply.ts`'s switch, before `default:` add:

```ts
      case 'folder.create':
      case 'folder.rename':
      case 'folder.move':
      case 'folder.delete':
        result = applyFolder(db, body, meta, deps);
        break;
```

(importing `applyFolder` from `./folders`). In `applyPlaylist`'s switch add:

```ts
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
      const unsorted = getPlaylist(db, body.playlistId)!.sections.find((s) => s.isUnsorted)!;
      j(body.playlistId, { action: 'track-add', entryId: body.entryId, sectionId: unsorted.id, sectionName: unsorted.name, trackId: null, ...snap });
      return applied({ added: true });
    }
```

(importing `folderExists`, `setPlaylistFolder` from `$lib/server/library/playlistFolders`, `addMissingEntry` from `playlists`, `journalPaths` from `./folders`).

- [ ] **Step 9: Run test to verify it passes**

Run: `bun verify scripts/verify-edit-folders.ts`
Expected: `PASS verify-edit-folders` (five `ok` lines).

- [ ] **Step 10: Run the edit and playlist suites, type check**

Run: `bun verify scripts/verify-edit-playlists.ts && bun verify scripts/verify-edit-entries.ts && bun verify scripts/verify-edit-facts.ts && bun verify scripts/verify-edit-replay.ts && bun verify scripts/verify-edit-validate.ts && bun verify scripts/verify-playlist-journal.ts && bun verify scripts/verify-playlists.ts && bun check`
Expected: all PASS; 0 errors. (Check each script first for real-library access: grep for `getDb(`, `booth.db`, `build/index`; skip and ledger any that has it.)

- [ ] **Step 11: Commit**

```bash
git add src/lib/server/edits/ src/lib/server/backup/playlistJournal.ts src/lib/server/library/playlists.ts scripts/verify-edit-folders.ts
git commit -m "feat(playlists): folder edits, missing-entry edit, folder paths in the playlist log (BOO-102)"
```

---

### Task 3: Restore rebuilds folders

**Files:**
- Modify: `src/lib/server/library/playlistFolders.ts` (`restorePlaylistFolder`)
- Modify: `scripts/restore-playlists.ts`
- Test: `scripts/verify-playlist-folders.ts` (add a case)

**Interfaces:**
- Consumes: `ensureFolderPath`, `setPlaylistFolder` (Task 1); `ReplayedPlaylist.folderPath` (Task 2).
- Produces: `restorePlaylistFolder(db, playlistId: string, path: string[] | undefined): boolean` — puts a playlist with no folder into the folder chain named by `path`; true when it did.

- [ ] **Step 1: Add the failing case** (before the PASS line of `scripts/verify-playlist-folders.ts`; add `restorePlaylistFolder` to its import)

```ts
// --- restore puts a playlist back in its folder, by names, and leaves a placed one alone ---
{
  const p = createPlaylist(db, 'restored');
  assert(restorePlaylistFolder(db, p.id, ['crates', 'old usb', 'new']) === true, 'placed');
  const placed = byId().get(p.id)!.folderId!;
  assert(JSON.stringify(folderPath(db, placed)) === JSON.stringify(['crates', 'old usb', 'new']), 'into the named chain, reusing what exists');
  assert(restorePlaylistFolder(db, p.id, ['elsewhere']) === false && byId().get(p.id)!.folderId === placed, 'a playlist already in a folder is left alone');
  assert(restorePlaylistFolder(db, createPlaylist(db, 'top').id, []) === false, 'an empty path changes nothing');
  console.log('ok restore');
}
```

- [ ] **Step 2: Run to verify it fails**

Run: `bun verify scripts/verify-playlist-folders.ts`
Expected: FAIL — `restorePlaylistFolder` is not exported.

- [ ] **Step 3: Implement**

```ts
/** Restore: put a playlist that sits nowhere into the folder chain these names describe. Additive, like every restore. */
export function restorePlaylistFolder(db: Database, playlistId: string, path: string[] | undefined): boolean {
  if (!path?.length) return false;
  const row = db.prepare(`SELECT folder_id FROM playlist WHERE id = ?`).get(playlistId) as { folder_id: string | null } | null;
  if (!row || row.folder_id) return false;
  setPlaylistFolder(db, playlistId, ensureFolderPath(db, path));
  return true;
}
```

In `scripts/restore-playlists.ts`, inside the per-playlist loop after the playlist exists (after the create / rule branch), add:

```ts
    if (p.folderPath?.length && !(db.prepare(`SELECT folder_id FROM playlist WHERE id = ?`).get(p.id) as { folder_id: string | null } | null)?.folder_id) {
      plan.push(`  "${p.name}": into folder ${p.folderPath.join(' › ')}`);
      restorePlaylistFolder(db, p.id, p.folderPath);
    }
```

(importing `restorePlaylistFolder` from `../src/lib/server/library/playlistFolders`). Do not run this script: it opens the real library.

- [ ] **Step 4: Run to verify it passes**

Run: `bun verify scripts/verify-playlist-folders.ts`
Expected: `PASS verify-playlist-folders` (five `ok` lines).

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/library/playlistFolders.ts scripts/restore-playlists.ts scripts/verify-playlist-folders.ts
git commit -m "feat(playlists): restore puts playlists back in their folders (BOO-102)"
```

---

### Task 4: Folder routes and the playlists store

**Files:**
- Modify: `src/lib/server/api/reads.ts` (`readPlaylists` adds `folders`)
- Create: `src/routes/api/playlists/folders/+server.ts`, `src/routes/api/playlists/folders/[id]/+server.ts`
- Modify: `src/routes/api/playlists/[id]/+server.ts` (PATCH accepts `folderId`)
- Modify: `src/lib/stores/playlists.svelte.ts`

**Interfaces:**
- Consumes: Task 2's edit bodies; `listFolders`.
- Produces: `GET /api/playlists` → `{ items, folders: PlaylistFolder[] }`; `POST /api/playlists/folders` `{ name, parentId? }` → 201 folder; `PATCH /api/playlists/folders/:id` `{ name? , parentId? }`; `DELETE /api/playlists/folders/:id`; `PATCH /api/playlists/:id` `{ folderId: string | null }`. Store: `folders: PlaylistFolder[]`, `createFolder(name, parentId?)`, `renameFolder(id, name)`, `moveFolder(id, parentId)`, `deleteFolder(id)`, `setPlaylistFolder(playlistId, folderId)`.

- [ ] **Step 1: `readPlaylists`**

```ts
export function readPlaylists(db: Database): ReadResult {
  return ok({ items: listPlaylists(db), folders: listFolders(db) });
}
```

(import `listFolders` from `$lib/server/library/playlistFolders`).

- [ ] **Step 2: Folder routes**

`src/routes/api/playlists/folders/+server.ts`:

```ts
import { error, json } from '@sveltejs/kit';
import { ulid } from 'ulid';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

/** POST { name, parentId? } → a new folder, at the top level or inside parentId. */
export const POST: RequestHandler = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw error(400, 'name required');
  const parentId = typeof body.parentId === 'string' ? body.parentId : null;
  return json(applyLocal(getDb(), { type: 'folder.create', folderId: ulid(), name, parentId }), { status: 201 });
};
```

`src/routes/api/playlists/folders/[id]/+server.ts`:

```ts
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

/** PATCH { name } renames; { parentId } moves (null: to the top level). */
export const PATCH: RequestHandler = async ({ params, request }) => {
  const body = await request.json().catch(() => ({}));
  const db = getDb();
  if (typeof body.name === 'string') {
    if (!body.name.trim()) throw error(400, 'name required');
    applyLocal(db, { type: 'folder.rename', folderId: params.id, name: body.name.trim() });
  }
  if (body.parentId !== undefined) {
    if (body.parentId !== null && typeof body.parentId !== 'string') throw error(400, 'parentId must be a folder id or null');
    applyLocal(db, { type: 'folder.move', folderId: params.id, parentId: body.parentId });
  }
  return new Response(null, { status: 204 });
};

/** DELETE → the folder goes; its playlists and subfolders move up one level. */
export const DELETE: RequestHandler = async ({ params }) => {
  applyLocal(getDb(), { type: 'folder.delete', folderId: params.id });
  return new Response(null, { status: 204 });
};
```

- [ ] **Step 3: Playlist PATCH accepts `folderId`**

In `src/routes/api/playlists/[id]/+server.ts`'s PATCH, after the existing fields are applied, add:

```ts
  if (body.folderId !== undefined) {
    if (body.folderId !== null && typeof body.folderId !== 'string') throw error(400, 'folderId must be a folder id or null');
    applyLocal(db, { type: 'playlist.folder', playlistId: params.id, folderId: body.folderId });
  }
```

(use the handler's existing `db` variable; if the handler returns early when nothing else changed, make sure the `folderId` branch runs before that return).

- [ ] **Step 4: The store**

In `playlists.svelte.ts`: add `folders = $state<PlaylistFolder[]>([]);` (type imported from `$lib/server/library/playlistFolders` as a type-only import, as `PlaylistSummary` is); in `loadList` set `this.folders = (data as { folders?: PlaylistFolder[] }).folders ?? [];`. Add methods, each sending through the store's existing `send` helper and then `await this.loadList()`:

```ts
  async createFolder(name: string, parentId: string | null = null) {
    const res = await this.send('POST', '/api/playlists/folders', { name, parentId });
    await this.loadList();
    return res.ok ? ((await res.json()) as PlaylistFolder) : null;
  }
  async renameFolder(id: string, name: string) { await this.send('PATCH', `/api/playlists/folders/${id}`, { name }); await this.loadList(); }
  async moveFolder(id: string, parentId: string | null) { await this.send('PATCH', `/api/playlists/folders/${id}`, { parentId }); await this.loadList(); }
  async deleteFolder(id: string) { await this.send('DELETE', `/api/playlists/folders/${id}`); await this.loadList(); }
  async setPlaylistFolder(playlistId: string, folderId: string | null) { await this.send('PATCH', `/api/playlists/${playlistId}`, { folderId }); await this.loadList(); }
```

- [ ] **Step 5: Type check and the edit suites**

Run: `bun check && bun verify scripts/verify-edit-folders.ts`
Expected: 0 errors; PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/api/reads.ts src/routes/api/playlists/folders src/routes/api/playlists/[id]/+server.ts src/lib/stores/playlists.svelte.ts
git commit -m "feat(playlists): folder routes and store (BOO-102)"
```

---

### Task 5: Folders in the sidebar, on the phone and in the picker

**Files:**
- Create: `src/lib/playlistTree.ts`
- Test: `scripts/verify-playlist-tree.ts`
- Modify: `src/lib/components/Rail.svelte`, `src/lib/components/DesktopShell.svelte` (pass `folders` and handlers), `src/lib/components/MobileShell.svelte`, `src/lib/components/PlaylistPicker.svelte`

**Interfaces:**
- Consumes: store from Task 4.
- Produces: `buildTree<P extends { id: string; folderId: string | null }>(folders: PlaylistFolder[], playlists: P[], keepEmpty: boolean): TreeNode<P>[]` where `type TreeNode<P> = { kind: 'folder'; folder: PlaylistFolder; children: TreeNode<P>[] } | { kind: 'playlist'; playlist: P }`; `folderLabel(folders, folderId): string` ("categories › deep").

- [ ] **Step 1: Write the failing test**

```ts
/**
 * The sidebar's tree: folders and playlists, sorted by name, folders first; a folder
 * shows only when it holds something of this section, unless empties are kept.
 * Run: bun verify scripts/verify-playlist-tree.ts
 */
import { buildTree, folderLabel } from '../src/lib/playlistTree';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const folders = [
  { id: 'F1', name: 'categories', parentId: null },
  { id: 'F2', name: 'deep', parentId: 'F1' },
  { id: 'F3', name: 'empty', parentId: null },
];
const plain = [
  { id: 'a', name: 'ambient', folderId: 'F1' },
  { id: 'b', name: 'Breaks', folderId: 'F2' },
  { id: 'z', name: 'zzz', folderId: null },
];
const shape = (nodes: ReturnType<typeof buildTree>): unknown =>
  nodes.map((n) => (n.kind === 'folder' ? { [n.folder.name]: shape(n.children) } : (n.playlist as { name: string }).name));

let t = buildTree(folders, plain, true);
assert(JSON.stringify(shape(t)) === JSON.stringify([{ categories: [{ deep: ['Breaks'] }, 'ambient'] }, { empty: [] }, 'zzz']), `folders first, by name, nested; got ${JSON.stringify(shape(t))}`);
t = buildTree(folders, [{ id: 'g', name: 'Gig', folderId: 'F2' }], false);
assert(JSON.stringify(shape(t)) === JSON.stringify([{ categories: [{ deep: ['Gig'] }] }]), `only folders holding something here, got ${JSON.stringify(shape(t))}`);
assert(folderLabel(folders, 'F2') === 'categories › deep' && folderLabel(folders, null) === '', 'labels');
console.log('PASS verify-playlist-tree');
```

- [ ] **Step 2: Run to verify it fails**

Run: `bun verify scripts/verify-playlist-tree.ts`
Expected: FAIL — cannot find module `../src/lib/playlistTree`.

- [ ] **Step 3: Write `playlistTree.ts`**

```ts
import type { PlaylistFolder } from '$lib/server/library/playlistFolders';

export type TreeNode<P> = { kind: 'folder'; folder: PlaylistFolder; children: TreeNode<P>[] } | { kind: 'playlist'; playlist: P };

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/**
 * Folders and playlists as the sidebar shows them: folders first, then
 * playlists, each by name. A folder appears when it holds a playlist of this
 * section at any depth, or always when `keepEmpty` (the Playlists section,
 * where empty folders live).
 */
export function buildTree<P extends { id: string; name: string; folderId: string | null }>(folders: PlaylistFolder[], playlists: P[], keepEmpty: boolean): TreeNode<P>[] {
  const known = new Set(folders.map((f) => f.id));
  const level = (parentId: string | null): TreeNode<P>[] => {
    const subs = folders
      .filter((f) => (f.parentId && known.has(f.parentId) ? f.parentId : null) === parentId)
      .sort((a, b) => byName(a.name, b.name))
      .map((folder) => ({ kind: 'folder' as const, folder, children: level(folder.id) }))
      .filter((n) => keepEmpty || hasPlaylists(n));
    const items = playlists
      .filter((p) => (p.folderId && known.has(p.folderId) ? p.folderId : null) === parentId)
      .sort((a, b) => byName(a.name, b.name))
      .map((playlist) => ({ kind: 'playlist' as const, playlist }));
    return [...subs, ...items];
  };
  return level(null);
}

function hasPlaylists<P>(n: TreeNode<P>): boolean {
  return n.kind === 'playlist' || n.children.some(hasPlaylists);
}

/** "categories › deep" for a folder; '' for the top level. */
export function folderLabel(folders: PlaylistFolder[], folderId: string | null): string {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names: string[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id && byId.has(id) && !seen.has(id); id = byId.get(id)!.parentId) { seen.add(id); names.unshift(byId.get(id)!.name); }
  return names.join(' › ');
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `bun verify scripts/verify-playlist-tree.ts`
Expected: `PASS verify-playlist-tree`.

- [ ] **Step 5: The sidebar (`Rail.svelte`)**

- New props: `folders?: PlaylistFolder[]`, `onCreateFolder?: (name: string) => void`, `onRenameFolder?: (id: string, name: string) => void`, `onDeleteFolder?: (id: string) => void`, `onMovePlaylist?: (playlistId: string, folderId: string | null) => void`, `onMoveFolder?: (folderId: string, parentId: string | null) => void`.
- Replace `{#each plainPlaylists as p}` with `{#each buildTree(folders, plainPlaylists, true) as node}{@render treeNode(node, 0)}{/each}`, and the gigs `{#each}` with `buildTree(folders, gigs, false)`.
- `treeNode` snippet: a playlist node renders the existing `playlistItem` (indented by `depth * 12px` with an inline `padding-left` style), made `draggable="true"` with `ondragstart={(e) => e.dataTransfer?.setData('application/x-booth-playlist', p.id)}`. A folder node renders a row with a disclosure triangle and the name. It toggles open/closed (state in a `$state<Record<string, boolean>>` loaded from and saved to `localStorage` key `booth.rail.folders`, inside try/catch). It accepts drops of `application/x-booth-playlist` (calls `onMovePlaylist(id, folder.id)`) and `application/x-booth-folder` (calls `onMoveFolder(id, folder.id)`), and is itself draggable as `application/x-booth-folder`. Its children render at `depth + 1` when open.
- The section label "Playlists" (and "Gigs") accepts the same drops with `folderId`/`parentId` `null` (move to the top level).
- A folder row has a "⋯" button showing inline "rename" (an input like the new-playlist one, Enter saves, Escape cancels) and "delete" (inline confirm: "Delete the folder? Its playlists move up a level."), never `confirm()`.
- Add `＋ New folder` beside `＋ New playlist`, using the same inline input with a `creatingFolder` flag.
- Track and record drops onto playlist rows keep working exactly as before (`onPlaylistDrop`); a playlist drag carries only the playlist type, so `onPlaylistDrop` ignores it.

- [ ] **Step 6: Wire it (`DesktopShell.svelte`)**

Pass `folders={playlists.folders}` and the handlers: `onCreateFolder={(n) => playlists.createFolder(n)}`, `onRenameFolder={(id, n) => playlists.renameFolder(id, n)}`, `onDeleteFolder={(id) => playlists.deleteFolder(id)}`, `onMovePlaylist={(p, f) => playlists.setPlaylistFolder(p, f)}`, `onMoveFolder={(f, p) => playlists.moveFolder(f, p)}`.

- [ ] **Step 7: Phone (`MobileShell.svelte`) and picker (`PlaylistPicker.svelte`)**

- Phone: in the playlist list (the `{#each [{ label: 'Gigs' … }, { label: 'Playlists' … }]}` block), render each group's items with `buildTree(playlists.folders, group.items, group.label === 'Playlists')`. Folder rows are collapsible headers (open by default) and children are indented. No dragging on the phone.
- Picker: show `folderLabel(playlists.folders, p.folderId)` as a muted prefix on each row, and match the filter against `${folderLabel(...)} ${p.name}`.

- [ ] **Step 8: Type check**

Run: `bun check`
Expected: 0 errors.

- [ ] **Step 9: Check on a throwaway server (CDP harness, 1400×900)**

Copy the real library to scratch with `sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"` and start `bun --bun vite dev --port 5197 --strictPort` with `BOOTH_DB_PATH`, `BOOTH_INBOX_PATH`, `BOOTH_BACKUP_PATH`, `BOOTH_SETTINGS_PATH`, `BOOTH_LIBRARY_PATH` at scratch and `BOOTH_NO_SYNC=1`. Through the API on that server, create a folder "test", move p001 into it, and create a subfolder. Screenshot the sidebar.
Expected: "test" with p001 and the subfolder under it in the Playlists section; collapse hides them. Then delete "test" through the UI's inline confirm and screenshot: p001 back at the top level. Kill only the server's PID.

- [ ] **Step 10: Commit**

```bash
git add src/lib/playlistTree.ts scripts/verify-playlist-tree.ts src/lib/components/Rail.svelte src/lib/components/DesktopShell.svelte src/lib/components/MobileShell.svelte src/lib/components/PlaylistPicker.svelte
git commit -m "feat(playlists): folders in the sidebar, on the phone and in the picker (BOO-102)"
```

---

### Task 6: Reading Music.app playlists

**Files:**
- Create: `src/lib/server/sources/local/musicPlaylists.ts`
- Test: `scripts/verify-music-playlists.ts`

**Interfaces:**
- Produces: `interface SourceEntry { key: string; artist: string; title: string; album: string | null }`; `interface SourcePlaylist { sourceId: string; name: string; parentId: string | null; kind: 'folder' | 'plain' | 'smart'; entries: SourceEntry[] }`; `readMusicPlaylists(xml: string): SourcePlaylist[]` (`key` = the track's Persistent ID).

- [ ] **Step 1: Write the failing test**

```ts
/**
 * Music.app's playlists from its library export. Load-bearing claims:
 *  - built-in lists are skipped; folders, plain and smart playlists are told apart;
 *  - parents come from Parent Persistent ID;
 *  - entries keep their order and carry the track's Persistent ID and names,
 *    including a track with no file (which Booth's library reader skips).
 * Run: bun verify scripts/verify-music-playlists.ts
 */
import { readMusicPlaylists } from '../src/lib/server/sources/local/musicPlaylists';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const track = (id: number, pid: string, name: string, artist: string, loc: string | null) =>
  `<key>${id}</key><dict><key>Track ID</key><integer>${id}</integer><key>Persistent ID</key><string>${pid}</string><key>Name</key><string>${name}</string><key>Artist</key><string>${artist}</string><key>Album</key><string>LP</string>${loc ? `<key>Location</key><string>${loc}</string>` : ''}</dict>`;
const items = (ids: number[]) => `<key>Playlist Items</key><array>${ids.map((i) => `<dict><key>Track ID</key><integer>${i}</integer></dict>`).join('')}</array>`;
const xml = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>Tracks</key><dict>${track(1, 'AAA1', 'One', 'Ann', 'file:///m/1.m4a')}${track(2, 'AAA2', 'Two', 'Bob', 'file:///m/2.m4a')}${track(3, 'AAA3', 'Cloud', 'Cy', null)}</dict>
<key>Playlists</key><array>
<dict><key>Name</key><string>Library</string><key>Master</key><true/><key>Playlist Persistent ID</key><string>M</string>${items([1, 2, 3])}</dict>
<dict><key>Name</key><string>Music</string><key>Distinguished Kind</key><integer>4</integer><key>Playlist Persistent ID</key><string>D</string>${items([1, 2])}</dict>
<dict><key>Name</key><string>categories</string><key>Folder</key><true/><key>Playlist Persistent ID</key><string>F</string></dict>
<dict><key>Name</key><string>jungle / breaks</string><key>Parent Persistent ID</key><string>F</string><key>Playlist Persistent ID</key><string>P1</string>${items([2, 3, 1])}</dict>
<dict><key>Name</key><string>recent</string><key>Smart Info</key><data>AAAA</data><key>Smart Criteria</key><data>AAAA</data><key>Playlist Persistent ID</key><string>S1</string>${items([1])}</dict>
<dict><key>Name</key><string>empty</string><key>Playlist Persistent ID</key><string>P2</string></dict>
</array></dict></plist>`;

const lists = readMusicPlaylists(xml);
const by = new Map(lists.map((l) => [l.sourceId, l]));
assert(!by.has('M') && !by.has('D'), 'built-in lists skipped');
assert(by.get('F')!.kind === 'folder' && by.get('P1')!.kind === 'plain' && by.get('S1')!.kind === 'smart', 'kinds told apart');
assert(by.get('P1')!.parentId === 'F' && by.get('F')!.parentId === null, 'parents');
assert(JSON.stringify(by.get('P1')!.entries.map((e) => e.key)) === JSON.stringify(['AAA2', 'AAA3', 'AAA1']), 'order and persistent ids');
assert(by.get('P1')!.entries[1].title === 'Cloud' && by.get('P1')!.entries[1].artist === 'Cy', 'a track with no file still has its names');
assert(by.get('P2')!.entries.length === 0, 'an empty playlist reads as empty');
console.log('PASS verify-music-playlists');
```

- [ ] **Step 2: Run to verify it fails**

Run: `bun verify scripts/verify-music-playlists.ts`
Expected: FAIL — cannot find module `../src/lib/server/sources/local/musicPlaylists`.

- [ ] **Step 3: Write the reader**

```ts
import * as plist from 'plist';

/**
 * Music.app's playlists and playlist folders, from its library export, for
 * importing into Booth. Built-in lists (the library itself, Music, Downloaded
 * and the like) are skipped. A smart playlist's items are the tracks it holds
 * now; its rules (an undocumented binary format) are not read.
 */
export interface SourceEntry { key: string; artist: string; title: string; album: string | null }
export interface SourcePlaylist { sourceId: string; name: string; parentId: string | null; kind: 'folder' | 'plain' | 'smart'; entries: SourceEntry[] }

type Dict = Record<string, unknown>;

export function readMusicPlaylists(xml: string): SourcePlaylist[] {
  const parsed = plist.parse(xml) as { Tracks?: Record<string, Dict>; Playlists?: Dict[] };
  const tracks = new Map<number, SourceEntry>();
  for (const [id, t] of Object.entries(parsed.Tracks ?? {})) {
    const key = t['Persistent ID'];
    if (typeof key !== 'string') continue;
    tracks.set(Number(id), { key, artist: String(t['Artist'] ?? ''), title: String(t['Name'] ?? ''), album: typeof t['Album'] === 'string' ? t['Album'] : null });
  }
  const out: SourcePlaylist[] = [];
  for (const p of parsed.Playlists ?? []) {
    if (p['Master'] === true || p['Distinguished Kind'] !== undefined) continue;
    const sourceId = p['Playlist Persistent ID'];
    if (typeof sourceId !== 'string') continue;
    const kind = p['Folder'] === true ? 'folder' : 'Smart Info' in p || 'Smart Criteria' in p ? 'smart' : 'plain';
    const entries = kind === 'folder' ? [] : ((p['Playlist Items'] as Dict[] | undefined) ?? [])
      .map((i) => tracks.get(Number(i['Track ID'])))
      .filter((e): e is SourceEntry => !!e);
    out.push({ sourceId, name: String(p['Name'] ?? ''), parentId: typeof p['Parent Persistent ID'] === 'string' ? p['Parent Persistent ID'] : null, kind, entries });
  }
  return out;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `bun verify scripts/verify-music-playlists.ts`
Expected: `PASS verify-music-playlists`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/sources/local/musicPlaylists.ts scripts/verify-music-playlists.ts
git commit -m "feat(import): read Music.app playlists and folders (BOO-102)"
```

---

### Task 7: The import engine

**Files:**
- Create: `src/lib/server/library/playlistImport.ts`
- Test: `scripts/verify-playlist-import.ts`

**Interfaces:**
- Consumes: `SourcePlaylist` (Task 6); edits `folder.create`, `playlist.create`, `playlist.folder`, `entry.add`, `entry.addMissing` (Task 2); `applyEdit`, `ApplyDeps`.
- Produces: `musicTrackFor(db): (persistentId: string) => string | null`; `importState(db, source: string, items: SourcePlaylist[]): Map<string, { importedAt: string; stillInBooth: boolean }>`; `importPlaylists(db, deps: ApplyDeps, source: string, items: SourcePlaylist[], pick: string[], resolve: (key: string) => string | null): ImportSummary` with `ImportSummary = { playlists: number; folders: number; tracks: number; missing: number; duplicates: number }`; `class ImportError extends Error`.

- [ ] **Step 1: Write the failing test**

```ts
/**
 * Importing picked playlists. Load-bearing claims:
 *  - picked playlists come in with their folders (ancestors created as needed), order kept;
 *  - an entry Booth has becomes a track entry; one it doesn't becomes a missing row; a duplicate is dropped;
 *  - importing again reuses folders already imported, and brings back nothing unpicked;
 *  - a folder imported before but deleted in Booth is created again, not referenced dead;
 *  - an import that fails partway leaves nothing behind, and the log ends with deletes for what it created.
 * Run: bun verify scripts/verify-playlist-import.ts
 */
import { listPlaylists, getPlaylist } from '../src/lib/server/library/playlists';
import { listFolders } from '../src/lib/server/library/playlistFolders';
import { applyEdit } from '../src/lib/server/edits/apply';
import { importPlaylists, importState, ImportError } from '../src/lib/server/library/playlistImport';
import type { SourcePlaylist } from '../src/lib/server/sources/local/musicPlaylists';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, deps } = makeFixture();
// Two tracks Booth has.
db.exec(`INSERT INTO artist (id, name) VALUES ('ar', 'Ann')`);
db.exec(`INSERT INTO track (id, title, artist_id) VALUES ('t1', 'One', 'ar'), ('t2', 'Two', 'ar')`);
const resolve = (key: string) => ({ K1: 't1', K2: 't2' } as Record<string, string>)[key] ?? null;
const e = (key: string, title: string) => ({ key, artist: 'Ann', title, album: null });
const items: SourcePlaylist[] = [
  { sourceId: 'F', name: 'categories', parentId: null, kind: 'folder', entries: [] },
  { sourceId: 'G', name: 'deep', parentId: 'F', kind: 'folder', entries: [] },
  { sourceId: 'P1', name: 'jungle / breaks', parentId: 'G', kind: 'plain', entries: [e('K2', 'Two'), e('K9', 'Cloud only'), e('K1', 'One'), e('K2', 'Two')] },
  { sourceId: 'P2', name: 'other', parentId: 'F', kind: 'plain', entries: [e('K1', 'One')] },
  { sourceId: 'S1', name: 'recent', parentId: null, kind: 'smart', entries: [e('K1', 'One')] },
];

// --- 1. one playlist, two folders deep ---------------------------------------------------------
let s = importPlaylists(db, deps, 'music', items, ['P1'], resolve);
assert(s.playlists === 1 && s.folders === 2 && s.tracks === 2 && s.missing === 1 && s.duplicates === 1, `summary, got ${JSON.stringify(s)}`);
const p1 = listPlaylists(db).find((p) => p.name === 'jungle / breaks')!;
const folders = listFolders(db);
assert(folders.length === 2 && folders.find((f) => f.id === p1.folderId)!.name === 'deep', 'in its folder, with the folder above it');
const entries = getPlaylist(db, p1.id)!.sections.flatMap((x) => x.entries);
assert(JSON.stringify(entries.map((x) => x.track?.id ?? `missing:${x.snapshot.title}`)) === JSON.stringify(['t2', 'missing:Cloud only', 't1']), `order kept, missing kept, duplicate dropped; got ${JSON.stringify(entries.map((x) => x.track?.id ?? x.snapshot.title))}`);
console.log('ok import');

// --- 2. again: folders reused, nothing unpicked, the state says what's in ----------------------
s = importPlaylists(db, deps, 'music', items, ['P2', 'S1'], resolve);
assert(s.playlists === 2 && s.folders === 0 && listFolders(db).length === 2, `folders reused, got ${JSON.stringify(s)}`);
assert(listPlaylists(db).length === 3 && listPlaylists(db).every((p) => !p.rule), 'the smart one comes in as a plain playlist');
const st = importState(db, 'music', items);
assert(st.get('P1')?.stillInBooth && st.get('S1')?.importedAt && st.has('G'), 'imported playlists and the folders made for them are known');
console.log('ok import again');

// --- 3. a folder deleted in Booth is created again on the next import that needs it --------------
const deep = listFolders(db).find((f) => f.name === 'deep')!;
applyEdit(db, { at: new Date().toISOString(), origin: 'desktop', body: { type: 'folder.delete', folderId: deep.id } }, deps);
applyEdit(db, { at: new Date().toISOString(), origin: 'desktop', body: { type: 'playlist.delete', playlistId: p1.id } }, deps);
assert(importState(db, 'music', items).get('P1')?.stillInBooth === false, 'a deleted import is known as not in Booth');
s = importPlaylists(db, deps, 'music', items, ['P1'], resolve);
const again = listPlaylists(db).find((p) => p.name === 'jungle / breaks')!;
assert(s.folders === 1 && listFolders(db).find((f) => f.id === again.folderId)?.name === 'deep', `the deleted folder is made again, got ${JSON.stringify(s)}`);
console.log('ok deleted folder recreated');

// --- 4. a failure partway leaves nothing --------------------------------------------------------
const countBefore = { p: listPlaylists(db).length, f: listFolders(db).length, r: (db.prepare(`SELECT COUNT(*) AS n FROM playlist_import`).get() as { n: number }).n };
const broken: SourcePlaylist[] = [
  { sourceId: 'N1', name: 'new one', parentId: null, kind: 'plain', entries: [e('K1', 'One')] },
  { sourceId: 'N2', name: '', parentId: null, kind: 'plain', entries: [] }, // no name: playlist.create refuses
];
let err: unknown;
try { importPlaylists(db, deps, 'music', broken, ['N1', 'N2'], resolve); } catch (x) { err = x; }
assert(err instanceof ImportError, `refused, got ${err}`);
const countAfter = { p: listPlaylists(db).length, f: listFolders(db).length, r: (db.prepare(`SELECT COUNT(*) AS n FROM playlist_import`).get() as { n: number }).n };
assert(JSON.stringify(countAfter) === JSON.stringify(countBefore), `nothing left behind, ${JSON.stringify(countBefore)} → ${JSON.stringify(countAfter)}`);
// Every playlist the log saw created but the database doesn't have must end with a delete, or a restore brings it back.
const events = deps.log.journal.filter((x) => x.kind === 'playlist') as { id: string; body: { action: string } }[];
for (const id of new Set(events.filter((x) => x.body.action === 'create').map((x) => x.id))) {
  if (db.prepare(`SELECT 1 FROM playlist WHERE id = ?`).get(id)) continue;
  assert(events.filter((x) => x.id === id).at(-1)!.body.action === 'delete', `the log closes ${id} with a delete`);
}
console.log('ok failure leaves nothing');

console.log('PASS verify-playlist-import');
```

The fixture (`scripts/edits-fixture.ts`) already has three tracks; the `t1`/`t2` inserts above add two more with fixed ids.

- [ ] **Step 2: Run to verify it fails**

Run: `bun verify scripts/verify-playlist-import.ts`
Expected: FAIL — cannot find module `../src/lib/server/library/playlistImport`.

- [ ] **Step 3: Write the engine**

```ts
import type { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { applyEdit } from '../edits/apply';
import type { ApplyDeps } from '../edits/result';
import type { EditBody } from '../edits/types';
import type { SourcePlaylist } from '../sources/local/musicPlaylists';
import { folderExists } from './playlistFolders';

/**
 * Importing playlists from another app, once. Picked playlists come in as
 * plain Booth playlists (a smart one as the tracks it holds now), inside the
 * folders above them, which are created as needed or reused when imported
 * before and still in Booth. Every change is an edit, so it is journalled and
 * reaches the cloud like a hand edit. It only ever adds.
 *
 * All or nothing: the edits run in one transaction, and if any is refused the
 * transaction is rolled back and the playlist log gets a delete for every
 * playlist the import had created, so a restore never resurrects it.
 */
export class ImportError extends Error {}

export interface ImportSummary { playlists: number; folders: number; tracks: number; missing: number; duplicates: number }

/** Music.app persistent id → Booth track, following a file onto Booth's copy. */
export function musicTrackFor(db: Database): (persistentId: string) => string | null {
  const q = db.prepare(
    `SELECT sl.entity_id FROM catalog_entry ce
       LEFT JOIN audio_file c ON c.copy_of = ce.file_id
       JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id IN (ce.file_id, c.id)
      WHERE ce.catalog = 'music' AND ce.catalog_id = ? LIMIT 1`,
  );
  return (id) => (q.get(id) as { entity_id: string } | null)?.entity_id ?? null;
}

const recordOf = (db: Database, source: string, sourceId: string) =>
  db.prepare(`SELECT booth_id, imported_at, kind FROM playlist_import WHERE source = ? AND source_id = ?`).get(source, sourceId) as { booth_id: string; imported_at: string; kind: string } | null;

/** What was imported before, and whether it's still in Booth. */
export function importState(db: Database, source: string, items: SourcePlaylist[]): Map<string, { importedAt: string; stillInBooth: boolean }> {
  const out = new Map<string, { importedAt: string; stillInBooth: boolean }>();
  for (const it of items) {
    const r = recordOf(db, source, it.sourceId);
    if (!r) continue;
    const still = r.kind === 'folder' ? folderExists(db, r.booth_id) : !!db.prepare(`SELECT 1 FROM playlist WHERE id = ?`).get(r.booth_id);
    out.set(it.sourceId, { importedAt: r.imported_at, stillInBooth: still });
  }
  return out;
}

export function importPlaylists(db: Database, deps: ApplyDeps, source: string, items: SourcePlaylist[], pick: string[], resolve: (key: string) => string | null): ImportSummary {
  const byId = new Map(items.map((i) => [i.sourceId, i]));
  const summary: ImportSummary = { playlists: 0, folders: 0, tracks: 0, missing: 0, duplicates: 0 };
  const created: string[] = [];
  const at = new Date().toISOString();
  const apply = (body: EditBody) => {
    const r = applyEdit(db, { at, origin: 'desktop', body }, deps);
    if (r.status !== 'applied') throw new ImportError(`${body.type}: ${r.reason ?? r.status}`);
    return r;
  };
  const remember = db.prepare(
    `INSERT INTO playlist_import (source, source_id, kind, booth_id) VALUES (?, ?, ?, ?)
     ON CONFLICT (source, source_id) DO UPDATE SET booth_id = excluded.booth_id, kind = excluded.kind, imported_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  );
  const folders = new Map<string, string>();
  const folderFor = (sourceId: string | null): string | null => {
    if (!sourceId) return null;
    const it = byId.get(sourceId);
    if (!it || it.kind !== 'folder') return null;
    const known = folders.get(sourceId);
    if (known) return known;
    const rec = recordOf(db, source, sourceId);
    if (rec?.kind === 'folder' && folderExists(db, rec.booth_id)) { folders.set(sourceId, rec.booth_id); return rec.booth_id; }
    const parentId = folderFor(it.parentId);
    const folderId = ulid();
    apply({ type: 'folder.create', folderId, name: it.name || 'Untitled folder', parentId });
    remember.run(source, sourceId, 'folder', folderId);
    summary.folders++;
    folders.set(sourceId, folderId);
    return folderId;
  };

  try {
    db.transaction(() => {
      for (const sourceId of pick) {
        const it = byId.get(sourceId);
        if (!it || it.kind === 'folder') continue;
        const folderId = folderFor(it.parentId);
        const playlistId = ulid();
        apply({ type: 'playlist.create', playlistId, unsortedId: ulid(), name: it.name, targetMinutes: null, rule: null });
        created.push(playlistId);
        if (folderId) apply({ type: 'playlist.folder', playlistId, folderId });
        const seen = new Set<string>();
        for (const e of it.entries) {
          const trackId = resolve(e.key);
          if (trackId && seen.has(trackId)) { summary.duplicates++; continue; }
          if (trackId) {
            seen.add(trackId);
            apply({ type: 'entry.add', playlistId, entryId: ulid(), trackId, sectionId: null });
            summary.tracks++;
          } else {
            apply({ type: 'entry.addMissing', playlistId, entryId: ulid(), artist: e.artist, title: e.title, album: e.album, position: null });
            summary.missing++;
          }
        }
        remember.run(source, sourceId, 'playlist', playlistId);
        summary.playlists++;
      }
    })();
  } catch (e) {
    // Rolled back in the database; the log is a file, so close what it recorded.
    for (const id of created) deps.journal.playlist(db, id, { action: 'delete' }, { at: new Date().toISOString(), origin: 'desktop' });
    throw e instanceof ImportError ? e : new ImportError(e instanceof Error ? e.message : String(e));
  }
  return summary;
}
```

The rolled-back playlists no longer have rows, so the live log names their delete events "(unknown)"; replay drops a playlist by id on `delete`, whatever the name.

- [ ] **Step 4: Run to verify it passes**

Run: `bun verify scripts/verify-playlist-import.ts`
Expected: `PASS verify-playlist-import` (four `ok` lines).

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/library/playlistImport.ts scripts/verify-playlist-import.ts
git commit -m "feat(import): import picked playlists with their folders, all or nothing (BOO-102)"
```

---

### Task 8: The import screen and a run on a copy of the real library

**Files:**
- Create: `src/routes/api/playlists/import/music/+server.ts`
- Create: `src/lib/components/PlaylistImportPanel.svelte`
- Modify: `src/lib/components/SyncRunHistory.svelte` (render the panel in the local section)
- Create: `scripts/probe-playlist-import.ts`

**Interfaces:**
- Consumes: `readMusicPlaylists` (Task 6); `importPlaylists`, `importState`, `musicTrackFor`, `ImportError` (Task 7); `liveDeps` from `$lib/server/edits/live`.
- Produces: `GET /api/playlists/import/music` → `{ items: { sourceId, name, parentId, kind, count, importedAt: string | null, stillInBooth: boolean }[] }` (400 with a message when the export isn't set or readable); `POST` `{ pick: string[] }` → `ImportSummary` (400 with the reason on `ImportError`).

- [ ] **Step 1: The route**

```ts
import { error, json } from '@sveltejs/kit';
import { readFileSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { env } from '$lib/server/env';
import { getDb } from '$lib/server/db';
import { liveDeps } from '$lib/server/edits/live';
import { ImportError, importPlaylists, importState, musicTrackFor } from '$lib/server/library/playlistImport';
import { readMusicPlaylists } from '$lib/server/sources/local/musicPlaylists';

function read() {
  const path = env.ITUNES_XML_PATH;
  if (!path) throw error(400, 'Booth isn’t connected to Apple Music yet.');
  try { return readMusicPlaylists(readFileSync(path, 'utf8')); } catch { throw error(400, `Booth couldn’t read the Apple Music library export at ${path}. Export it again from the Music app (File → Library → Export Library…).`); }
}

/** GET → Music.app's playlists and folders, with what was imported before. */
export const GET: RequestHandler = () => {
  const items = read();
  const state = importState(getDb(), 'music', items);
  return json({ items: items.map((i) => ({ sourceId: i.sourceId, name: i.name, parentId: i.parentId, kind: i.kind, count: i.entries.length, importedAt: state.get(i.sourceId)?.importedAt ?? null, stillInBooth: state.get(i.sourceId)?.stillInBooth ?? false })) });
};

/** POST { pick } → import those playlists (with their folders). */
export const POST: RequestHandler = async ({ request }) => {
  const body = await request.json().catch(() => ({}));
  const pick = Array.isArray(body.pick) ? body.pick.filter((x: unknown): x is string => typeof x === 'string') : [];
  if (!pick.length) throw error(400, 'Pick at least one playlist.');
  const db = getDb();
  try {
    return json(importPlaylists(db, liveDeps, 'music', read(), pick, musicTrackFor(db)));
  } catch (e) {
    if (e instanceof ImportError) throw error(400, `The import stopped and nothing was added: ${e.message}`);
    throw e;
  }
};
```

- [ ] **Step 2: The panel**

`PlaylistImportPanel.svelte`: a section titled "Playlists from Apple Music" with an "Import playlists…" link that loads `GET /api/playlists/import/music` and shows:
- the tree (indent by depth from `parentId`; folders bold) with a checkbox per playlist and per folder. Ticking a folder ticks every playlist under it; a folder's own checkbox shows ticked when all its playlists are ticked.
- defaults: plain playlists ticked unless `importedAt` is set; smart ones unticked with a muted "smart: comes in as today's tracks"; an imported one shows "imported on <date>" (and "deleted from Booth" when `!stillInBooth`), unticked.
- each playlist's track count; an "Import N playlists" button (disabled at 0); then the summary: "Imported N playlists and M tracks." plus "K tracks Booth doesn't have are kept as missing; add their folder in Sources to connect them." when K > 0, plus "D duplicate entries left out." when D > 0. It calls `playlists.loadList()` from `$lib/stores/playlists.svelte` afterwards so the sidebar shows them.
- errors from the API shown in the panel's problem style; never `alert()`.

Style it like `TakeoverPanel.svelte` (same section, label, link and button styles, copied into this component's own `<style>`). Render it in `SyncRunHistory.svelte`'s local-only row, after `<FolderSourcesPanel …/>`.

- [ ] **Step 3: The probe**

`scripts/probe-playlist-import.ts`:

```ts
/**
 * Import Luke's Music.app playlists into a SCRATCH copy of the library, with a
 * fake playlist log, and print what came in. Reads the export read-only;
 * never opens ~/.booth/booth.db for writing.
 *
 *   sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"
 *   bun scripts/probe-playlist-import.ts <scratch>/booth.db
 */
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { importPlaylists, musicTrackFor } from '../src/lib/server/library/playlistImport';
import { getPlaylist, listPlaylists } from '../src/lib/server/library/playlists';
import { folderPath } from '../src/lib/server/library/playlistFolders';
import { readMusicPlaylists } from '../src/lib/server/sources/local/musicPlaylists';

const scratch = process.argv[2];
if (!scratch || scratch.includes('/.booth/')) { console.error('pass a scratch copy, not the real library'); process.exit(1); }
const db = new Database(scratch);
runMigrations(db);
const items = readMusicPlaylists(readFileSync(join(homedir(), 'Music/Music/Library.xml'), 'utf8'));
const pick = items.filter((i) => i.kind === 'plain').map((i) => i.sourceId);
const log: unknown[] = [];
const deps = {
  localOrigin: 'desktop',
  journal: { annotation: () => {}, styleColor: () => {}, playlist: (_db: unknown, id: string, body: unknown) => { log.push({ id, body }); } },
  ownedWrites: { tracks: () => {}, release: () => {} },
  requestDiscogsSync: () => {},
};
const before = new Set(listPlaylists(db).map((p) => p.id));
const s = importPlaylists(db, deps as never, 'music', items, pick, musicTrackFor(db));
console.log('summary', s);
for (const p of listPlaylists(db).filter((p) => !before.has(p.id))) {
  const d = getPlaylist(db, p.id)!;
  const missing = d.sections.flatMap((x) => x.entries).filter((e) => !e.track).length;
  console.log(`${[...folderPath(db, p.folderId), p.name].join(' › ')}: ${p.trackCount} tracks, ${missing} missing`);
}
console.log(`log events: ${log.length} (fake; nothing written to the real playlist log)`);
```

- [ ] **Step 4: Type check and run the probe on a scratch copy**

Run: `bun check`, then `sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"` and `bun scripts/probe-playlist-import.ts <scratch>/booth.db`.
Expected: summary with 5 playlists and 2 folders (Luke's 5 plain playlists: ambient, jungle / breaks, 001, p2, frits); each line's track count matches the export's item count minus missing and duplicates; "log events" > 0. Compare with the export by hand for one playlist (frits: 99 items).

- [ ] **Step 5: Screenshot the panel on a throwaway server**

On a throwaway server as in Task 5 (scratch copy, `BOOTH_NO_SYNC=1`, scratch `BOOTH_BACKUP_PATH` so the log goes to scratch) with `ITUNES_XML_PATH` set to the real export path (read-only), open Sources → Local, click "Import playlists…" and screenshot.
Expected: the tree with "categories" and "playlists" folders, plain playlists ticked, the three smart ones unticked and labelled. Click Import, screenshot the summary and the sidebar's new folders. Kill only the server's PID.

- [ ] **Step 6: Commit**

```bash
git add src/routes/api/playlists/import src/lib/components/PlaylistImportPanel.svelte src/lib/components/SyncRunHistory.svelte scripts/probe-playlist-import.ts
git commit -m "feat(import): pick and import Apple Music playlists from Sources (BOO-102)"
```

---

### Task 9: Docs

**Files:**
- Modify: `docs/CONTEXT.md`
- Modify: `docs/superpowers/specs/2026-11-22-playlist-import-design.md`

- [ ] **Step 1: CONTEXT** — add a "Playlist folders and import (2026-11)" paragraph near the playlists notes. Cover:
  - folders: the table, edits through the edits layer, `folder` events in the playlist log with names, and restore by path;
  - sorting by name, deleting moves things up, the sidebar sections rule;
  - the Music.app reader: what it skips, and smart playlists as today's tracks;
  - the import engine: edits, `entry.addMissing`, the `playlist_import` record, all-or-nothing with log deletes, and folders reused or recreated;
  - the probe;
  - what's not done yet: rekordbox playlists, the stick's folder tree (Sync to stick), empty folders aren't in the log so restore doesn't rebuild them.

- [ ] **Step 2: Spec** — record the rulings:
  - order within a level is by name, not manual;
  - one tree under Playlists, gigs in their own section with folders;
  - the stick's folder tree moves to the Sync to stick project;
  - empty folders aren't restored.

- [ ] **Step 3: Commit**

```bash
git add docs/CONTEXT.md docs/superpowers/specs/2026-11-22-playlist-import-design.md
git commit -m "docs: playlist folders and Apple Music import in CONTEXT and the spec (BOO-102)"
```
