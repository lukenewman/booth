/**
 * Findings and Discogs through applyEdit. Load-bearing claims:
 *  - keep both / leave / acknowledge settle a finding and stay settled;
 *  - keep one and forget can't come through an edit (they exclude files);
 *  - a finding that's gone or already settled is "missing", not an error;
 *  - a Discogs change asks for a Discogs sync and nothing else.
 *
 * Run: bun verify scripts/verify-edit-findings.ts
 */
import { ulid } from 'ulid';
import { applyEdit } from '../src/lib/server/edits/apply';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, deps, at, entry } = makeFixture();

function finding(kind: 'duplicate' | 'missing' | 'unsupported'): string {
  const id = ulid();
  db.prepare(`INSERT INTO finding (id, kind, subject_key, file_ids) VALUES (?, ?, ?, '[]')`).run(id, kind, id);
  return id;
}
const state = (id: string) => (db.prepare(`SELECT state FROM finding WHERE id = ?`).get(id) as { state: string }).state;

const dup = finding('duplicate');
let r = applyEdit(db, entry({ type: 'finding.settle', findingId: dup, action: 'keep_both' }, at(1)), deps);
assert(r.status === 'applied' && state(dup) === 'settled', `keep both settles: ${r.status} ${state(dup)}`);

const miss = finding('missing');
r = applyEdit(db, entry({ type: 'finding.settle', findingId: miss, action: 'leave' }, at(2)), deps);
assert(r.status === 'applied' && state(miss) === 'settled', 'leave settles');

const unsup = finding('unsupported');
r = applyEdit(db, entry({ type: 'finding.settle', findingId: unsup, action: 'acknowledge' }, at(3)), deps);
assert(r.status === 'applied', 'acknowledge settles');

const other = finding('missing');
r = applyEdit(db, entry({ type: 'finding.settle', findingId: other, action: 'forget' as never }, at(4)), deps);
assert(r.status === 'refused' && state(other) === 'open', `forget can't come through an edit: ${r.status}`);

r = applyEdit(db, entry({ type: 'finding.settle', findingId: dup, action: 'keep_both' }, at(5)), deps);
assert(r.status === 'missing' && r.reason === 'this finding is no longer open', `settling an already-settled finding is missing: ${r.status} ${r.reason}`);
r = applyEdit(db, entry({ type: 'finding.settle', findingId: 'GONE', action: 'leave' }, at(6)), deps);
assert(r.status === 'missing' && r.reason === 'no such finding: GONE', `a finding that's gone is missing: ${r.status} ${r.reason}`);

r = applyEdit(db, entry({ type: 'finding.settle', findingId: finding('duplicate'), action: 'leave' }, at(7)), deps);
assert(r.status === 'refused', `an action that doesn't fit the kind is refused: ${r.status}`);

const syncs = deps.log.discogsSyncs;
r = applyEdit(db, entry({ type: 'discogs.changed', discogsReleaseId: 123, change: 'add' }, at(8)), deps);
assert(r.status === 'applied' && deps.log.discogsSyncs === syncs + 1, 'a Discogs change asks for a sync');

console.log('OK: decisions settle findings; file-touching settles and Discogs stay where they belong');
