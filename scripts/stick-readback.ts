/**
 * What would a sync bring back from a Booth stick? A dry run of the read-back
 * behind bringing player edits home (BOO-212): every track the stick's record
 * names, sorted into same / booth / player / both / unknown, plus the files
 * that couldn't be read.
 *
 *   bun scripts/stick-readback.ts --root DIR [--db PATH] [--baseline DIR]
 *
 * --root is a stick, or a snapshot from `stick-diff.ts snapshot`. The library
 * database (default BOOTH_DB_PATH, else ~/.booth/booth.db) is opened read-only.
 * --baseline is a snapshot taken right after a sync: for tracks whose record has
 * no fingerprint yet, what Booth wrote is read from there instead of worked out,
 * so a stick synced before fingerprints existed can be checked.
 * Writes nothing anywhere.
 */
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readRecord } from '../src/lib/server/stick/record';
import { readBack } from '../src/lib/server/stick/readback';
import { readStickAnalysis } from '../src/lib/server/stick/stickAnalysis';
import { yourEdits } from '../src/lib/server/stick/wrote';

const arg = (name: string) => {
	const i = process.argv.indexOf(name);
	return i > 0 ? process.argv[i + 1] : undefined;
};
const root = arg('--root');
if (!root) {
	console.error('usage: bun scripts/stick-readback.ts --root DIR [--db PATH] [--baseline DIR]');
	process.exit(2);
}
const dbPath = arg('--db') ?? process.env.BOOTH_DB_PATH ?? join(homedir(), '.booth/booth.db');
const baseline = arg('--baseline');

const record = readRecord(root);
if (!record) {
	console.error(`no Booth record on ${root}`);
	process.exit(1);
}
const db = new Database(dbPath, { readonly: true });

let fromBaseline = 0;
if (baseline) {
	for (const t of record.tracks) {
		if (t.wrote || t.analysisKey === 'none') continue;
		const at = (ext: string) => join(baseline, t.anlz.folder, `${t.anlz.stem}.${ext}`);
		if (!existsSync(at('DAT')) || !existsSync(at('EXT'))) continue;
		try {
			const { cues, grid } = readStickAnalysis({ dat: readFileSync(at('DAT')), ext: readFileSync(at('EXT')) });
			t.wrote = { cues, grid, mine: yourEdits(db, t.fileId) };
			fromBaseline++;
		} catch {
			// Left to be worked out, as with no baseline.
		}
	}
}

const rb = readBack(db, root, record);
if (rb.takeover) {
	console.log('The stick\'s database was rewritten elsewhere (takeover): nothing is read back.');
	process.exit(0);
}
const counts: Record<string, number> = {};
for (const t of rb.tracks) counts[t.case] = (counts[t.case] ?? 0) + 1;
console.log(`${record.tracks.length} tracks on the record, ${rb.tracks.length} read${baseline ? ` (${fromBaseline} fingerprinted from the baseline)` : ''}`);
for (const c of ['same', 'booth', 'player', 'both', 'unknown']) console.log(`  ${c}: ${counts[c] ?? 0}`);
console.log(`  unreadable: ${rb.unreadable.length}`);
console.log(`  held: ${rb.tracks.filter((t) => t.hold).length}, guarded: ${rb.tracks.filter((t) => t.guarded).length}`);

const changed = rb.tracks.filter((t) => t.case !== 'same');
if (changed.length) console.log('\nChanged:');
for (const t of changed) {
	const bits: string[] = [t.case];
	if (t.wrote) bits.push(`cues ${t.wrote.cues.length} → ${t.stick.cues.length}`);
	if (t.wrote && t.stick.grid?.offsetMs) bits.push(`nudge ${t.stick.grid.offsetMs} ms`);
	if (t.listsChanged) bits.push('listsChanged');
	if (t.unknownSections.length) bits.push(`unknown sections: ${t.unknownSections.join(' ')}`);
	if (t.guarded) bits.push('guarded');
	if (t.hold) bits.push(`held: ${t.hold}`);
	console.log(`  ${t.usbPath}: ${bits.join(', ')}`);
}
// A player that updated only one file's lists would read as unchanged: name those wherever they are.
for (const t of rb.tracks.filter((x) => x.case === 'same' && x.listsChanged)) console.log(`  ${t.usbPath}: same, listsChanged`);
for (const t of rb.tracks.filter((x) => x.case === 'same' && x.unknownSections.length)) console.log(`  ${t.usbPath}: same, unknown sections: ${t.unknownSections.join(' ')}`);
if (rb.unreadable.length) console.log('\nUnreadable:');
for (const u of rb.unreadable) console.log(`  ${u.usbPath}: ${u.reason}`);
db.close();
