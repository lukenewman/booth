// A sync is the difference between the record on the stick and what it should hold.
import { conversionFor, planSync, type SyncPlan } from '../src/lib/server/stick/plan';
import type { DesiredState, DesiredTrack } from '../src/lib/server/stick/desired';
import type { StickRecord, StickTrack } from '../src/lib/server/stick/record';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const track = (k: string, ext = 'mp3'): DesiredTrack => ({ trackId: `t${k}`, fileId: `f${k}`, path: `/lib/${k}.${ext}`, title: k, artist: 'Artist', album: 'Album', year: null, genre: null, durationMs: 1000, trackNumber: null });
const desired = (...ts: DesiredTrack[]): DesiredState => ({
	tree: [{ kind: 'playlist', name: 'P', fileIds: ts.map((t) => t.fileId) }],
	tracks: new Map(ts.map((t) => [t.fileId, t])),
	skipped: [],
	playlistKeys: {},
});
const stat: Record<string, { size: number; mtimeMs: number }> = {};
const onStick: Record<string, number> = {};
let keys: Record<string, string> = {};
const opts = {
	analysisKeyFor: (f: string) => keys[f] ?? 'booth:1:a',
	codecOf: (p: string) => (p.endsWith('.flac') ? 'flac' : p.endsWith('.m4a') ? 'alac' : 'mp3'),
	stickSize: (u: string) => onStick[u] ?? null,
	sourceStat: (p: string) => stat[p] ?? { size: 100, mtimeMs: 1 },
};
/** What a completed sync would record. */
function apply(prev: StickRecord | null, plan: SyncPlan): StickRecord {
	const kept = [...plan.copy, ...plan.reanalyse, ...plan.keep].map((p): StickTrack => {
		onStick[p.usbPath] = 100;
		return { fileId: p.fileId, stickTrackId: p.stickTrackId, usbPath: p.usbPath, size: 100, source: { path: p.desired.path, ...opts.sourceStat(p.desired.path) }, converted: p.convert, analysisKey: p.analysisKey, anlz: { folder: '', stem: 'ANLZ0000' }, artworkId: 0 };
	});
	for (const r of plan.remove) delete onStick[r.usbPath];
	return { version: 1, stickId: 's', writtenAt: '', pdbSha1: null, nextTrackId: plan.nextTrackId, tracks: kept, artwork: prev?.artwork ?? [] };
}

const a = track('a'), b = track('b'), c = track('c');
const p1 = planSync(null, desired(a, b), opts);
assert(p1.copy.length === 2 && p1.keep.length === 0 && p1.bytesToCopy === 200, 'fresh stick: everything copies');
assert(new Set(p1.copy.map((p) => p.stickTrackId)).size === 2, 'distinct track ids');
let rec = apply(null, p1);
const p2 = planSync(rec, desired(a, b), opts);
assert(p2.copy.length === 0 && p2.keep.length === 2 && p2.reanalyse.length === 0, 'nothing changed: nothing copies');

stat['/lib/a.mp3'] = { size: 100, mtimeMs: 2 };
assert(planSync(rec, desired(a, b), opts).copy.length === 0, 'a time a millisecond apart (an older Bun wrote the record) is the same file');
stat['/lib/a.mp3'] = { size: 100, mtimeMs: 5000 };
const p3 = planSync(rec, desired(a, b), opts);
const again = p3.copy.find((p) => p.fileId === 'fa');
const before = rec.tracks.find((t) => t.fileId === 'fa')!;
assert(p3.copy.length === 1 && again?.usbPath === before.usbPath && again.stickTrackId === before.stickTrackId, 'a changed source copies again, same path and id');
rec = apply(rec, p3);

const p4 = planSync(rec, desired(b, c), opts);
assert(p4.remove.length === 1 && p4.remove[0].fileId === 'fa' && p4.copy.length === 1 && p4.copy[0].fileId === 'fc', 'dropped track removed, new one copied');
assert(p4.copy[0].stickTrackId > Math.max(...rec.tracks.map((t) => t.stickTrackId)), 'a new track never reuses an id');
rec = apply(rec, p4);

keys = { fb: 'booth:2:b' };
const p5 = planSync(rec, desired(b, c), opts);
assert(p5.reanalyse.length === 1 && p5.reanalyse[0].fileId === 'fb' && p5.copy.length === 0, 'new analysis: rewrite analysis only');
keys = {};

onStick[rec.tracks.find((t) => t.fileId === 'fc')!.usbPath] = 40;
const p6 = planSync(rec, desired(b, c), opts);
assert(p6.copy.some((p) => p.fileId === 'fc'), 'a half-copied file (wrong size on the stick) copies again');

const flac = planSync(null, desired(track('d', 'flac')), opts);
assert(flac.copy[0].convert === 'aiff' && flac.copy[0].usbPath.endsWith('.aif') && flac.conversions === 1, 'FLAC becomes AIFF');
assert(conversionFor('/x.m4a', 'aac') === null && conversionFor('/x.m4a', 'alac') === 'aiff' && conversionFor('/x.ogg', 'vorbis') === 'mp3' && conversionFor('/x.wav', 'pcm_s16le') === null, 'conversion rules');
if (failures) process.exit(1);
