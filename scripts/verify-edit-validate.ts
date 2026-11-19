/**
 * Edits from the network are checked before they reach the log. Load-bearing:
 *  - every edit kind's well-formed body passes, unchanged;
 *  - a wrong type (starred: "false"), a missing id, an unknown type or extra
 *    junk fields are refused, with a reason naming the field.
 *
 * Run: bun verify scripts/verify-edit-validate.ts
 */
import { validateEditBody } from '../src/lib/server/edits/validate';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const good: unknown[] = [
  { type: 'track.star', trackId: 'T', starred: true },
  { type: 'track.note', trackId: 'T', note: null },
  { type: 'track.bpm', trackId: 'T', bpm: 124 },
  { type: 'release.vet', releaseId: 'R', vetted: false },
  { type: 'release.tags', releaseId: 'R', tags: { genres: ['House'], styles: [] } },
  { type: 'release.tags', releaseId: 'R', tags: null },
  { type: 'style.color', style: 'Deep House', slot: 3 },
  { type: 'playlist.create', playlistId: 'P', unsortedId: 'U', name: 'Sat', targetMinutes: null, rule: null },
  { type: 'playlist.rename', playlistId: 'P', name: 'x' },
  { type: 'playlist.delete', playlistId: 'P' },
  { type: 'playlist.target', playlistId: 'P', minutes: 90 },
  { type: 'playlist.vinylOnly', playlistId: 'P', on: true },
  { type: 'playlist.rule', playlistId: 'P', rule: { starred: true } },
  { type: 'section.add', playlistId: 'P', sectionId: 'S', name: 'x' },
  { type: 'section.rename', playlistId: 'P', sectionId: 'S', name: 'x' },
  { type: 'section.delete', playlistId: 'P', sectionId: 'S' },
  { type: 'section.order', playlistId: 'P', sectionIds: ['U', 'S'] },
  { type: 'entry.add', playlistId: 'P', entryId: 'E', trackId: 'T', sectionId: null },
  { type: 'entry.remove', playlistId: 'P', entryId: 'E' },
  { type: 'entry.move', playlistId: 'P', entryId: 'E', sectionId: 'S', index: 0 },
  { type: 'entry.order', playlistId: 'P', trackIds: ['T'] },
  { type: 'crate.add', playlistId: 'P', releaseId: 'R' },
  { type: 'crate.remove', playlistId: 'P', releaseId: 'R' },
  { type: 'finding.settle', findingId: 'F', action: 'keep_both' },
  { type: 'discogs.changed', discogsReleaseId: 123, change: 'add' },
];
for (const g of good) {
  const r = validateEditBody(g);
  assert(r.ok, `valid ${JSON.stringify(g)} refused: ${!r.ok && r.error}`);
  assert(JSON.stringify(r.body) === JSON.stringify(g), `valid body passes unchanged: ${JSON.stringify(g)}`);
}

const badBodies: [unknown, string][] = [
  [{ type: 'track.star', trackId: 'T', starred: 'false' }, 'starred'],
  [{ type: 'track.star', starred: true }, 'trackId'],
  [{ type: 'track.bpm', trackId: 'T', bpm: '124' }, 'bpm'],
  [{ type: 'entry.move', playlistId: 'P', entryId: 'E', sectionId: 'S', index: -1 }, 'index'],
  [{ type: 'section.order', playlistId: 'P', sectionIds: ['U', 3] }, 'sectionIds'],
  [{ type: 'finding.settle', findingId: 'F', action: 'forget' }, 'action'],
  [{ type: 'nope' }, 'type'],
  [{ type: 'track.star', trackId: 'T', starred: true, extra: 1 }, 'extra'],
  [null, 'object'],
];
for (const [b, field] of badBodies) {
  const r = validateEditBody(b);
  assert(!r.ok && r.error.includes(field), `bad ${JSON.stringify(b)} refused naming ${field}: ${JSON.stringify(r)}`);
}

console.log('OK: edit bodies from the network are checked field by field');
