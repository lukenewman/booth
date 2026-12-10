/**
 * What did a player write to a stick? For the hardware check behind bringing
 * player edits back (BOO-213): snapshot a stick, use it on the decks, snapshot
 * it again, and diff the two.
 *
 *   bun scripts/stick-diff.ts snapshot --root /Volumes/STICK --out DIR
 *   bun scripts/stick-diff.ts diff BEFORE_DIR AFTER_DIR
 *
 * A snapshot copies the whole PIONEER folder (database, analysis files, Booth's
 * record; a few MB) and lists every other file on the stick with its size and
 * date. It only reads the stick. The diff reports files added, removed or
 * changed; for analysis files, which sections changed, with the beat grid and
 * cues decoded on both sides; for the databases, which tables gained, lost or
 * changed rows, and whether Booth would read the change as a takeover. Works on
 * rekordbox-made sticks too: tracks are named from each analysis file's own
 * audio path.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { readBeatGrid, readPath, readSections } from '../src/lib/server/cdj/anlz';
import { readCues } from '../src/lib/server/cdj/cues';
import { contentFingerprint, readTableRows, readTrackFiles } from '../src/lib/server/cdj/pdbRead';
import { Table } from '../src/lib/server/cdj/pdb';

interface FileEntry {
	size: number;
	mtime: string;
	sha1?: string;
}

const sha1 = (b: Uint8Array) => new Bun.CryptoHasher('sha1').update(b).digest('hex');
/** macOS's own droppings, listed apart so they don't bury what the player wrote. */
const isMacNoise = (p: string) => /(^|\/)(\.Spotlight-V100|\.fseventsd|\.Trashes|\.TemporaryItems|\._[^/]*|\.DS_Store)(\/|$)/.test(p);

function walk(root: string, at = root, out: string[] = []): string[] {
	for (const name of readdirSync(at)) {
		const p = join(at, name);
		let st;
		try {
			st = statSync(p);
		} catch {
			continue;
		}
		if (st.isDirectory()) walk(root, p, out);
		else out.push(relative(root, p));
	}
	return out;
}

function snapshot(root: string, out: string) {
	if (!existsSync(join(root, 'PIONEER'))) throw new Error(`no PIONEER folder in ${root}`);
	if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} exists and isn't empty`);
	mkdirSync(out, { recursive: true });
	const files: Record<string, FileEntry> = {};
	for (const rel of walk(root)) {
		const st = statSync(join(root, rel));
		const e: FileEntry = { size: st.size, mtime: st.mtime.toISOString() };
		if (rel.startsWith('PIONEER/')) {
			const bytes = readFileSync(join(root, rel));
			e.sha1 = sha1(bytes);
			mkdirSync(dirname(join(out, rel)), { recursive: true });
			copyFileSync(join(root, rel), join(out, rel));
		}
		files[rel] = e;
	}
	writeFileSync(join(out, 'files.json'), JSON.stringify({ root, takenAt: new Date().toISOString(), files }, null, '\t'));
	const pioneer = Object.keys(files).filter((f) => f.startsWith('PIONEER/')).length;
	console.log(`snapshot of ${root}: ${Object.keys(files).length} files, ${pioneer} under PIONEER copied to ${out}`);
}

// ---------------------------------------------------------------------------
// Decoding

/** Cues in a .DAT's PCOB lists (time and hot cue number only; the .EXT's PCO2 carries the rest). */
function readPcob(file: Uint8Array): { num: number; ms: number; loopMs?: number }[] {
	const out: { num: number; ms: number; loopMs?: number }[] = [];
	for (const s of readSections(file).sections.filter((x) => x.tag === 'PCOB')) {
		const v = new DataView(s.bytes.buffer, s.bytes.byteOffset, s.bytes.byteLength);
		const count = v.getUint16(18);
		let at = v.getUint32(4);
		for (let k = 0; k < count && at + 0x28 <= s.bytes.length; k++) {
			const len = v.getUint32(at + 8);
			const hot = v.getUint32(at + 12);
			const type = v.getUint8(at + 0x1c);
			const loop = v.getUint32(at + 0x24);
			out.push({ num: hot ? hot - 1 : -1, ms: v.getUint32(at + 0x20), ...(type === 2 && loop !== 0xffffffff ? { loopMs: loop } : {}) });
			at += len || 0x38;
		}
	}
	return out;
}

const cueLabel = (num: number) => (num >= 0 ? `hot ${'ABCDEFGH'[num] ?? num}` : 'memory');

function describeGrid(file: Uint8Array): string {
	const g = readBeatGrid(file);
	if (!g || !g.beats.length) return 'no grid';
	const tempos = [...new Set(g.beats.map((b) => b.tempoCenti / 100))];
	const first = g.beats[0];
	return `${g.beats.length} beats, first at ${first.timeMs} ms (beat ${first.beatInBar} of bar), tempo ${tempos.slice(0, 4).join('/')}${tempos.length > 4 ? '…' : ''}`;
}

function describeCues(file: Uint8Array, ext: string): string[] {
	if (ext === 'EXT')
		return readCues(file).map((c) => `${cueLabel(c.num)} ${(c.start * 1000).toFixed(0)} ms${c.end ? ` loop to ${(c.end * 1000).toFixed(0)}` : ''}${c.name ? ` "${c.name}"` : ''}${c.colour ? ` colour ${c.colour.join(',')}` : ''}`);
	return readPcob(file).map((c) => `${cueLabel(c.num)} ${c.ms} ms${c.loopMs !== undefined ? ` loop to ${c.loopMs}` : ''}`);
}

function safe<T>(f: () => T, fallback: T): T {
	try {
		return f();
	} catch {
		return fallback;
	}
}

function diffAnlz(a: Uint8Array | null, b: Uint8Array | null, ext: string): string[] {
	const lines: string[] = [];
	const secs = (f: Uint8Array | null) => new Map((f ? safe(() => readSections(f).sections, []) : []).map((s, i) => [`${s.tag}#${i}`, s.bytes]));
	const sa = secs(a);
	const sb = secs(b);
	const tags = (m: Map<string, Uint8Array>) => [...m.keys()].map((k) => k.split('#')[0]).join(' ');
	if (tags(sa) !== tags(sb)) lines.push(`sections: ${tags(sa) || '-'}  →  ${tags(sb) || '-'}`);
	const changed = [...sb.entries()].filter(([k, v]) => sa.has(k) && sha1(sa.get(k)!) !== sha1(v)).map(([k, v]) => `${k.split('#')[0]} (${sa.get(k)!.length}→${v.length} bytes)`);
	if (changed.length) lines.push(`changed sections: ${changed.join(', ')}`);
	if (a && b && a.subarray(0, 28).some((x, i) => x !== b[i])) lines.push(`header bytes changed`);
	const hasTag = (m: Map<string, Uint8Array>, t: string) => [...m.keys()].some((k) => k.startsWith(`${t}#`));
	if (hasTag(sa, 'PQTZ') || hasTag(sb, 'PQTZ')) {
		const ga = a ? safe(() => describeGrid(a), 'unreadable') : '-';
		const gb = b ? safe(() => describeGrid(b), 'unreadable') : '-';
		if (ga !== gb) lines.push(`grid: ${ga}`, `   →  ${gb}`);
		// The XDJ-700 records a grid nudge here: low 16 bits, signed milliseconds, negative = earlier. The beats stay put.
		const field = (m: Map<string, Uint8Array>) => {
			const q = [...m.entries()].find(([k]) => k.startsWith('PQTZ#'))?.[1];
			return q ? new DataView(q.buffer, q.byteOffset).getUint32(16) : null;
		};
		const fa = field(sa);
		const fb = field(sb);
		if (fa !== fb) {
			const low = (x: number | null) => (x === null ? '-' : ((x & 0xffff) << 16) >> 16);
			lines.push(`grid nudge: ${low(fa)} → ${low(fb)} ms (header field ${fa?.toString(16) ?? '-'} → ${fb?.toString(16) ?? '-'})`);
		}
	}
	const ca = a ? safe(() => describeCues(a, ext), ['unreadable']) : [];
	const cb = b ? safe(() => describeCues(b, ext), ['unreadable']) : [];
	// Players rewrite lists in their own order; only a change in the set counts.
	if ([...ca].sort().join('|') !== [...cb].sort().join('|')) {
		lines.push('cues before:', ...(ca.length ? ca.map((c) => `   ${c}`) : ['   none']));
		lines.push('cues after:', ...(cb.length ? cb.map((c) => `   ${c}`) : ['   none']));
	}
	return lines;
}

function diffPdb(name: string, a: Uint8Array | null, b: Uint8Array | null): string[] {
	const lines: string[] = [];
	const tableName = (t: number) => Object.entries(Table).find(([, v]) => v === t)?.[0] ?? `table ${t}`;
	for (let t = 0; t < 32; t++) {
		const ra = a ? readTableRows(a, t) : [];
		const rb = b ? readTableRows(b, t) : [];
		const ha = new Set(ra.map(sha1));
		const hb = new Set(rb.map(sha1));
		const added = rb.filter((r) => !ha.has(sha1(r)));
		const removed = ra.filter((r) => !hb.has(sha1(r)));
		if (!added.length && !removed.length) continue;
		lines.push(`${name === 'export.pdb' ? tableName(t) : `table ${t}`}: ${ra.length}→${rb.length} rows, ${added.length} new or changed, ${removed.length} gone or changed`);
		if (name === 'export.pdb' && t === Table.tracks) {
			const ida = new Map(ra.map((r) => [new DataView(r.buffer, r.byteOffset).getUint32(0x48, true), sha1(r)]));
			for (const r of added) {
				const id = new DataView(r.buffer, r.byteOffset).getUint32(0x48, true);
				lines.push(`   track row ${id} ${ida.has(id) ? 'changed' : 'added'}`);
			}
		}
	}
	if (name === 'export.pdb' && a && b) {
		const same = contentFingerprint(a) === contentFingerprint(b);
		lines.push(same ? "Booth's takeover check: unchanged (reads as history only)" : "Booth's takeover check: CHANGED — the next sync would ask about a takeover");
	}
	return lines;
}

// ---------------------------------------------------------------------------

function diff(before: string, after: string) {
	const load = (d: string) => JSON.parse(readFileSync(join(d, 'files.json'), 'utf8')).files as Record<string, FileEntry>;
	const fa = load(before);
	const fb = load(after);
	const read = (d: string, rel: string) => (existsSync(join(d, rel)) ? new Uint8Array(readFileSync(join(d, rel))) : null);
	const all = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort();
	const changed = all.filter((f) => !fa[f] || !fb[f] || fa[f].size !== fb[f].size || fa[f].sha1 !== fb[f].sha1 || (!fa[f].sha1 && fa[f].mtime !== fb[f].mtime));
	const noise = changed.filter(isMacNoise);
	const real = changed.filter((f) => !isMacNoise(f));

	// Name analysis folders after their tracks: the newest database's paths, keyed by analysis path.
	const pdb = read(after, 'PIONEER/rekordbox/export.pdb') ?? read(before, 'PIONEER/rekordbox/export.pdb');
	const trackByAnlz = new Map((pdb ? readTrackFiles(pdb) : []).map((t) => [t.analyzePath.replace(/\.DAT$/i, '').toLowerCase(), t]));

	console.log(`${real.length} files differ${noise.length ? ` (plus ${noise.length} macOS index files, not shown)` : ''}\n`);
	for (const f of real) {
		const state = !fa[f] ? 'ADDED' : !fb[f] ? 'REMOVED' : 'CHANGED';
		const dates = `${fa[f]?.mtime ?? '-'} → ${fb[f]?.mtime ?? '-'}`;
		console.log(`${state} ${f}  (${fa[f]?.size ?? '-'} → ${fb[f]?.size ?? '-'} bytes; ${dates})`);
		const a = read(before, f);
		const b = read(after, f);
		const ext = f.split('.').pop()!.toUpperCase();
		let lines: string[] = [];
		if (/^PIONEER\/USBANLZ\//i.test(f) && ['DAT', 'EXT', '2EX'].includes(ext)) {
			const key = `/${f.replace(/\.(DAT|EXT|2EX)$/i, '')}`.toLowerCase();
			const pathIn = (x: Uint8Array | null) => (x ? safe(() => readPath(readSections(x).sections.find((s) => s.tag === 'PPTH')!.bytes), '') : '');
			const audio = pathIn(b) || pathIn(a) || trackByAnlz.get(key)?.filePath;
			if (audio) lines.push(`track: ${audio}${trackByAnlz.get(key) ? ` (row ${trackByAnlz.get(key)!.id})` : ''}`);
			lines.push(...diffAnlz(a, b, ext));
		} else if (/\.pdb$/i.test(f)) {
			lines = diffPdb(f.split('/').pop()!, a, b);
		} else if (f.endsWith('stick.json')) {
			lines.push("Booth's record changed (expected only after a Booth sync)");
		}
		for (const l of lines) console.log(`   ${l}`);
		console.log();
	}
}

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
	const i = rest.indexOf(`--${name}`);
	return i >= 0 ? rest[i + 1] : undefined;
};
if (cmd === 'snapshot' && flag('root') && flag('out')) snapshot(flag('root')!, flag('out')!);
else if (cmd === 'diff' && rest.length === 2) diff(rest[0], rest[1]);
else {
	console.error('usage:\n  bun scripts/stick-diff.ts snapshot --root /Volumes/STICK --out DIR\n  bun scripts/stick-diff.ts diff BEFORE_DIR AFTER_DIR');
	process.exit(1);
}
