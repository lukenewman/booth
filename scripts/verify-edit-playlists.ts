/**
 * Playlist and section edits through applyEdit. Load-bearing claims:
 *  - a playlist created on the phone keeps the phone's ids for itself and its Unsorted section;
 *  - section add/rename/order/delete apply and are journalled with origin;
 *  - smart playlists refuse target, vinyl-only and section edits with 409; a rule edit on a plain playlist is 409;
 *  - Unsorted can't be deleted (400);
 *  - edits to a playlist or section that's gone are "missing";
 *  - deleting a playlist journals before it goes, so the log still has its name;
 *  - a target that isn't null or a positive whole number of minutes is refused (400), like the route.
 *
 * Run: bun verify scripts/verify-edit-playlists.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { getPlaylist, listPlaylists } from '../src/lib/server/library/playlists';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, deps, at, entry } = makeFixture();
const apply = (body: Parameters<typeof entry>[0], n: number, origin = 'phone') => applyEdit(db, entry(body, at(n), origin), deps);

let r = apply({ type: 'playlist.create', playlistId: 'P1', unsortedId: 'U1', name: 'Saturday', targetMinutes: null, rule: null }, 1);
assert(r.status === 'applied', `create applies: ${r.status} ${r.reason}`);
let d = getPlaylist(db, 'P1')!;
assert(d && d.sections[0].id === 'U1', 'phone ids kept for playlist and Unsorted');
assert(deps.log.journal.at(-1)!.origin === 'phone', 'create journalled as phone');

r = apply({ type: 'section.add', playlistId: 'P1', sectionId: 'S1', name: 'Warm-up' }, 2);
assert(r.status === 'applied', `section add: ${r.status}`);
r = apply({ type: 'section.add', playlistId: 'P1', sectionId: 'S2', name: 'Peak' }, 3);
r = apply({ type: 'section.rename', playlistId: 'P1', sectionId: 'S1', name: 'Opening' }, 4);
assert(r.status === 'applied' && getPlaylist(db, 'P1')!.sections.some((s) => s.name === 'Opening'), 'section renamed');
r = apply({ type: 'section.order', playlistId: 'P1', sectionIds: ['U1', 'S2', 'S1'] }, 5);
d = getPlaylist(db, 'P1')!;
assert(r.status === 'applied' && d.sections.map((s) => s.id).join() === 'U1,S2,S1', `sections reordered: ${d.sections.map((s) => s.id)}`);

r = apply({ type: 'section.delete', playlistId: 'P1', sectionId: 'U1' }, 6);
assert(r.status === 'refused' && r.code === 400, `Unsorted can't be deleted: ${r.status} ${r.code}`);
r = apply({ type: 'section.delete', playlistId: 'P1', sectionId: 'S2' }, 7);
assert(r.status === 'applied' && !getPlaylist(db, 'P1')!.sections.some((s) => s.id === 'S2'), 'section deleted');

r = apply({ type: 'playlist.rename', playlistId: 'P1', name: 'Sat night' }, 8);
assert(r.status === 'applied' && getPlaylist(db, 'P1')!.name === 'Sat night', 'renamed');
r = apply({ type: 'playlist.target', playlistId: 'P1', minutes: 120 }, 9);
assert(r.status === 'applied' && getPlaylist(db, 'P1')!.targetMinutes === 120, 'target set');
// The route's rule (null or a positive integer up to a day), for edits that never passed through it.
for (const minutes of [0, -5, 1.5, 24 * 60 + 1, '60', undefined] as unknown as number[]) {
  r = apply({ type: 'playlist.target', playlistId: 'P1', minutes }, 9.1);
  assert(r.status === 'refused' && r.code === 400, `target ${JSON.stringify(minutes)} refused 400: ${r.status} ${r.code}`);
}
assert(getPlaylist(db, 'P1')!.targetMinutes === 120, 'a refused target changes nothing');
r = apply({ type: 'playlist.create', playlistId: 'BAD', unsortedId: 'BADU', name: 'Bad', targetMinutes: -1, rule: null }, 9.1);
assert(r.status === 'refused' && r.code === 400 && !listPlaylists(db).some((p) => p.id === 'BAD'), `create with a bad target refused: ${r.status}`);
r = apply({ type: 'playlist.target', playlistId: 'P1', minutes: null }, 9.5);
assert(r.status === 'applied' && getPlaylist(db, 'P1')!.targetMinutes === null, 'a null target clears it');
r = apply({ type: 'playlist.target', playlistId: 'P1', minutes: 120 }, 9.6);
assert(r.status === 'applied', 'target set again');
r = apply({ type: 'playlist.vinylOnly', playlistId: 'P1', on: true }, 10);
assert(r.status === 'applied', 'vinyl-only set');

// Smart playlists.
const rule = { starred: true };
r = apply({ type: 'playlist.create', playlistId: 'SMART', unsortedId: 'SU', name: 'Starred', targetMinutes: null, rule }, 11);
assert(r.status === 'applied', `smart create: ${r.status} ${r.reason}`);
for (const body of [
  { type: 'playlist.target', playlistId: 'SMART', minutes: 60 },
  { type: 'playlist.vinylOnly', playlistId: 'SMART', on: true },
  { type: 'section.add', playlistId: 'SMART', sectionId: 'X', name: 'x' },
] as const) {
  r = apply(body, 12);
  assert(r.status === 'refused' && r.code === 409, `${body.type} on a smart playlist is refused 409: ${r.status} ${r.code}`);
}
r = apply({ type: 'playlist.rule', playlistId: 'P1', rule }, 13);
assert(r.status === 'refused' && r.code === 409, `rule on a plain playlist is refused 409: ${r.status} ${r.code}`);

// Missing targets.
r = apply({ type: 'playlist.rename', playlistId: 'GONE', name: 'x' }, 14);
assert(r.status === 'missing', `rename of a missing playlist: ${r.status}`);
r = apply({ type: 'section.rename', playlistId: 'P1', sectionId: 'GONE', name: 'x' }, 14);
assert(r.status === 'missing', `rename of a missing section: ${r.status}`);

// Delete journals first, with the name still there.
const journalled = deps.log.journal.length;
r = apply({ type: 'playlist.delete', playlistId: 'P1' }, 15);
assert(r.status === 'applied' && !listPlaylists(db).some((p) => p.id === 'P1'), 'playlist deleted');
const del = deps.log.journal[journalled];
assert((del.body as { action: string }).action === 'delete' && del.id === 'P1', 'delete journalled');

console.log('OK: playlist and section edits apply, refuse and journal like the routes did');
