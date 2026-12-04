import type { Database } from 'bun:sqlite';

const seen = new WeakMap<Database, Set<string>>();

/**
 * Whether the table exists yet. A hot-reloaded dev server keeps its open handle and runs new code
 * before that code's migration has run, so reads of a new table check first and degrade.
 * Only a found table is remembered: one that's missing may arrive with the next migration run.
 */
export function hasTable(db: Database, name: string): boolean {
	const known = seen.get(db) ?? new Set<string>();
	seen.set(db, known);
	if (known.has(name)) return true;
	if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name)) return false;
	known.add(name);
	return true;
}
