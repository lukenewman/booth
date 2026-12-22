/**
 * What goes along with a feedback message when its box is ticked (BOO-353): how the app is doing, and the
 * newest part of the log. Counts, dates and fixed words, never the usage numbers' id. It takes everything
 * it needs as arguments; live.ts has the real ones.
 */
import type { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { MAX_LOG_BYTES } from '../../feedback';
import { ATTENTION, round2 } from '../../usageReport';
import { openAttention, rekordboxImportedAt } from '../library/hub';
import { oldLogPath, tail } from '../log/file';
import { createNameScrub, libraryNames } from './names';

export interface AppNow {
	now: Date;
	booth: string;
	macos: string;
	chip: 'apple' | 'intel';
	desktop: boolean;
	/** Since it started, in seconds. */
	upFor: number;
	connected: { itunes: boolean; discogs: boolean; rekordbox: boolean; bandcamp: boolean };
	/** In words, without names. */
	analysis: () => string;
	/** Background jobs under way, in words without names. */
	jobs: () => { name: string; says: string }[];
	/** The running log's file; null: there is none. */
	log: string | null;
}

const minute = (at: string | Date) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const about = (n: number) => (n < 100 ? String(n) : `about ${round2(n).toLocaleString('en-US')}`);

function span(seconds: number): string {
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days`;
}

export function stateText(db: Database, o: AppNow): string {
	const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
	const synced = (source: string) => (db.prepare(`SELECT last_synced_at AS at FROM source_state WHERE source = ?`).get(source) as { at: string | null } | null)?.at ?? null;
	const lines: [what: string, says: () => string][] = [
		['Written', () => minute(o.now)],
		['booth', () => `${o.booth === '0.0.0' ? 'a local build' : o.booth}, ${o.desktop ? 'desktop app' : 'not the desktop app'}, running for ${span(o.upFor)}`],
		['Mac', () => `macOS ${o.macos}, ${o.chip === 'apple' ? 'Apple chip' : 'Intel'}`],
		['Library', () => `${about(count('SELECT COUNT(*) AS n FROM track'))} tracks, ${about(count('SELECT COUNT(*) AS n FROM release'))} releases, ${about(count('SELECT COUNT(*) AS n FROM playlist'))} playlists`],
		['Sources', () => {
			// One sync reads iTunes, folders and Bandcamp.
			const local = synced('local');
			const folders = count('SELECT COUNT(*) AS n FROM folder_source');
			const all: [name: string, on: boolean, at: string | null][] = [
				['iTunes', o.connected.itunes, local],
				['Discogs', o.connected.discogs, synced('discogs')],
				['rekordbox', o.connected.rekordbox, rekordboxImportedAt(db)],
				['Bandcamp', o.connected.bandcamp, local],
				[`${folders} ${folders === 1 ? 'folder' : 'folders'}`, folders > 0, local],
			];
			return all.filter(([, on]) => on).map(([name, , at]) => `${name} (${at ? `last read ${minute(at)}` : 'not read yet'})`).join(', ') || 'none connected';
		}],
		['Analysis', o.analysis],
		['Jobs running', () => o.jobs().map((j) => `${j.name}: ${j.says}`).join('; ') || 'none'],
		['Needs attention', () => {
			const open = openAttention(db);
			return ATTENTION.map((k) => `${k} ${open.get(k) ?? 0}`).join(', ');
		}],
	];
	return lines.map(([what, says]) => {
		try {
			return `${what}: ${says()}`;
		} catch {
			return `${what}: couldn’t be read`; // The rest is still worth sending, and this may be the problem itself.
		}
	}).join('\n');
}

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** The newest `max` bytes, from the start of a line. */
function newest(text: string, max: number): string {
	const bytes = new TextEncoder().encode(text);
	if (bytes.length <= max) return text;
	const end = bytes.subarray(bytes.length - max);
	return decode(end.subarray(end.indexOf(10) + 1));
}

/** The log's newest end, going back into the older file when the current one is short, without the library's names. */
export function logText(db: Database, path: string, max = MAX_LOG_BYTES): string {
	const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
	const older = size < max ? decode(tail(oldLogPath(path), max - size)) : '';
	// Cut again after: a removed name can be shorter than what stands in for it.
	return newest(createNameScrub(libraryNames(db))(older + decode(tail(path, max))), max).trimEnd();
}

export function attachedText(db: Database, o: AppNow): string {
	let log: string;
	try {
		log = (o.log && logText(db, o.log)) || 'empty';
	} catch {
		log = 'couldn’t be read'; // Never the log with only the first scrub.
	}
	return `State:\n${stateText(db, o)}\n\nLog, newest last:\n${log}`;
}
