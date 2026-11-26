// Booth's MP3 seek index (PVBR) must equal rekordbox's, byte for byte, for
// files rekordbox analysed.
//   bun scripts/verify-vbr.ts <file listing MP3 paths, one per line>
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { indexLocalAnalysis, readSections } from '../src/lib/server/cdj/anlz';
import { vbrIndex } from '../src/lib/server/cdj/vbr';

const files = readFileSync(process.argv[2], 'utf8').trim().split('\n');
const local = indexLocalAnalysis();
let failures = 0, checked = 0, skipped = 0;
for (const path of files) {
	const rb = local.get(basename(path).normalize('NFC'));
	if (rb?.length !== 1) { skipped++; continue; }
	const pvbr = readSections(readFileSync(join(rb[0].dir, 'ANLZ0000.DAT'))).sections.find((s) => s.tag === 'PVBR');
	if (!pvbr) { skipped++; continue; }
	const theirs = pvbr.bytes.subarray(16);
	const ours = vbrIndex(path);
	checked++;
	if (Buffer.compare(Buffer.from(ours), Buffer.from(theirs)) === 0) console.log('ok:', basename(path));
	else { console.error('FAIL:', basename(path)); failures++; }
}
console.log(`${checked - failures} of ${checked} equal rekordbox's (${skipped} skipped: no unique rekordbox analysis)`);
// Non-MP3s get rekordbox's all-zero table.
const zero = vbrIndex('/nonexistent/track.m4a');
if (!(zero.length === 1604 && zero.every((b) => b === 0))) { console.error('FAIL: non-MP3 table is 1604 zero bytes'); failures++; }
else console.log('ok: non-MP3 table is 1604 zero bytes');
if (failures) process.exit(1);
