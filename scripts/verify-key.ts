// Booth's key (BOO-143): key spellings, the detector on synthetic chords, the
// store round-trip, and precedence (Booth's analysis, then rekordbox, then the
// file's key tag). In-memory database only.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { keyName, parseKey } from '../src/lib/musicalKey';
import { analyzeKey, KEY_RATE } from '../src/lib/server/analysis/key';
import { loadAnalysis, saveAnalysis } from '../src/lib/server/analysis/store';
import { resolveKeyForTracks } from '../src/lib/server/library/musicalKey';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// Spellings files and DJ apps use, all to rekordbox's.
const spell = (s: string) => { const k = parseKey(s); return k ? keyName(k) : null; };
for (const [raw, want] of [['Am', 'Am'], ['F#m', 'F#m'], ['Bbmin', 'Bbm'], ['C major', 'C'], ['8A', 'Am'], ['8B', 'C'], ['1A', 'Abm'], ['12B', 'E'], ['1m', 'Am'], ['1d', 'C'], ['Eb', 'Eb'], ['D♭m', 'Dbm'], ['', null], ['13A', null], ['Ambient', null]] as const)
	assert(spell(raw) === want, `parse ${JSON.stringify(raw)} → ${want} (got ${spell(raw)})`);

// The detector on a sustained triad with a little of the scale's other notes: A minor, then C major.
function tones(freqs: [number, number][], seconds = 20): Float32Array {
	const out = new Float32Array(seconds * KEY_RATE);
	for (let i = 0; i < out.length; i++) {
		let v = 0;
		for (const [f, a] of freqs) for (let h = 1; h <= 3; h++) v += (a / h) * Math.sin((2 * Math.PI * f * h * i) / KEY_RATE);
		out[i] = 0.1 * v;
	}
	return out;
}
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const am = analyzeKey(tones([[hz(45), 1], [hz(57), 1], [hz(60), 0.8], [hz(64), 0.8], [hz(62), 0.2], [hz(65), 0.2], [hz(71), 0.2]]));
assert(am?.key === 'Am', `A minor chord → Am (got ${JSON.stringify(am)})`);
const c = analyzeKey(tones([[hz(48), 1], [hz(60), 1], [hz(64), 0.8], [hz(67), 0.8], [hz(62), 0.2], [hz(65), 0.2], [hz(69), 0.2]]));
assert(c?.key === 'C', `C major chord → C (got ${JSON.stringify(c)})`);
assert(analyzeKey(new Float32Array(KEY_RATE * 5)) === null, 'silence → no key');
assert(analyzeKey(new Float32Array(1000)) === null, 'too short → no key');

// Store round-trip and precedence.
const db = new Database(':memory:');
runMigrations(db);
db.prepare(`INSERT INTO artist (id, name) VALUES ('a1', 'Artist')`).run();
for (const t of ['t1', 't2', 't3', 't4']) {
	db.prepare(`INSERT INTO track (id, title, artist_id) VALUES (?, 'Song', 'a1')`).run(t);
	db.prepare(`INSERT INTO audio_file (id, path, tags) VALUES (?, ?, ?)`).run(`f-${t}`, `/x/${t}.mp3`, JSON.stringify({ key: '4A', booth: {} }));
	db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'test')`).run(t, `f-${t}`);
}
const base = { status: 'no_grid' as const, durationMs: 1000, grid: null, bpm: null, startMs: 0, confidence: null, waveforms: null };
saveAnalysis(db, 'f-t1', { size: 1, mtimeMs: 1 }, { ...base, key: { key: 'Gm', confidence: 0.91 } });
const stored = loadAnalysis(db, 'f-t1', { waveforms: false });
assert(stored?.key === 'Gm' && stored.keyConfidence === 0.91, `stored key and confidence (got ${stored?.key}, ${stored?.keyConfidence})`);
saveAnalysis(db, 'f-t2', { size: 1, mtimeMs: 1 }, { ...base, key: null });
for (const t of ['t1', 't2']) db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'key', '"Dm"')`).run(t);
db.prepare(`UPDATE audio_file SET tags = NULL WHERE id = 'f-t4'`).run();

const r = resolveKeyForTracks(db, ['t1', 't2', 't3', 't4']);
assert(r.get('t1')?.key === 'Gm' && r.get('t1')?.provider === 'booth', `Booth's key beats rekordbox's (got ${JSON.stringify(r.get('t1'))})`);
assert(r.get('t2')?.key === 'Dm' && r.get('t2')?.provider === 'rekordbox', `no Booth key: rekordbox's (got ${JSON.stringify(r.get('t2'))})`);
assert(r.get('t3')?.key === 'Fm' && r.get('t3')?.provider === 'tag', `neither: the file tag, respelled (got ${JSON.stringify(r.get('t3'))})`);
assert(!r.has('t4'), 'nothing anywhere: no key');

// A failed re-analysis clears Booth's key, so rekordbox's shows again.
saveAnalysis(db, 'f-t1', { size: 2, mtimeMs: 2 }, { failed: 'ffmpeg exited 1' });
assert(resolveKeyForTracks(db, ['t1']).get('t1')?.provider === 'rekordbox', 'failed analysis: back to rekordbox');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
