/**
 * Sync playlists to a stick folder from the command line (the app's Sticks
 * screen does the same).
 *
 *   bun scripts/sync-stick.ts --root DIR [--playlist NAME ...] [--folder NAME ...]
 *        [--db PATH] [--confirm-takeover] [--real-stick]
 *
 * Uses BOOTH_DB_PATH (or --db) and BOOTH_ANALYSIS_PATH like the app. Refuses a
 * root under /Volumes unless --real-stick is given, so a test can't write to a
 * real stick by accident. Without --playlist/--folder it reuses the selection
 * remembered for this stick.
 */
import { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { syncStick } from '../src/lib/server/stick/engine';
import { readRecord } from '../src/lib/server/stick/record';
import { createStick, getStick, recordSync, setSelection } from '../src/lib/server/stick/sticks';

const args = process.argv.slice(2);
const all = (name: string) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]] : []));
const one = (name: string) => all(name)[0];
const root = one('root') && resolve(one('root')!);
if (!root) {
	console.error('usage: bun scripts/sync-stick.ts --root DIR [--playlist NAME ...] [--folder NAME ...] [--db PATH] [--confirm-takeover] [--real-stick]');
	process.exit(1);
}
if (root.startsWith('/Volumes/') && !args.includes('--real-stick')) {
	console.error(`${root} looks like a real stick; pass --real-stick to write to it.`);
	process.exit(1);
}
const db = new Database(one('db') ?? process.env.BOOTH_DB_PATH ?? join(homedir(), '.booth/booth.db'));
runMigrations(db);

const idsByName = (table: 'playlist' | 'playlist_folder', names: string[]) =>
	names.map((n) => {
		const r = db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(n) as { id: string } | null;
		if (!r) throw new Error(`no ${table === 'playlist' ? 'playlist' : 'folder'} named ${n}`);
		return r.id;
	});
const record = readRecord(root);
const known = record ? getStick(db, record.stickId) : null;
const chosen = all('playlist').length || all('folder').length;
const selection = chosen ? { playlistIds: idsByName('playlist', all('playlist')), folderIds: idsByName('playlist_folder', all('folder')) } : known?.selection;
if (!selection) {
	console.error('nothing to sync: name --playlist or --folder (this stick has no remembered selection)');
	process.exit(1);
}

const result = await syncStick(db, root, selection, {
	confirmTakeover: args.includes('--confirm-takeover'),
	onProgress: (p) => {
		if (p.phase === 'copying' || p.phase === 'analysis') process.stdout.write(`\r${p.phase} ${p.done}/${p.total} ${(p.current ?? '').slice(0, 60).padEnd(60)}`);
		else console.log(`\n${p.phase}`);
	},
});
console.log();
if (!result.ok) {
	console.error('not synced:', JSON.stringify(result.problem));
	process.exit(2);
}
const stick = getStick(db, result.stickId) ?? createStick(db, root.split('/').pop() || 'Stick', result.stickId);
setSelection(db, stick.id, selection);
recordSync(db, stick.id, result);
const { playlistKeys: _, ...summary } = result;
console.log(JSON.stringify(summary, null, 2));
process.exit(0);
