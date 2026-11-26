/**
 * Reading rows back out of an export.pdb, for the one thing a sync must keep
 * from the old database: the history playlists a player wrote while it played
 * from the stick. Layout as pdb.ts writes it (and crate-digger documents):
 * each table's pages chain from the header; a data page's rows sit in a heap
 * after a 0x28-byte header, indexed from the end of the page in groups of 16
 * (offsets, then presence flags marking which rows are live).
 */
import { PAGE_SIZE, Table, type RowBuilder } from './pdb';

const PAGE_HEADER = 0x28;
const ROW_GROUP_BYTES = 0x24;

/** Every live row of one table, as raw bytes. A damaged or empty file reads as no rows. */
export function readTableRows(pdb: Uint8Array, type: number): Uint8Array[] {
	if (pdb.length < PAGE_SIZE) return [];
	const v = new DataView(pdb.buffer, pdb.byteOffset, pdb.byteLength);
	const tables = v.getUint32(8, true);
	const pages = Math.floor(pdb.length / PAGE_SIZE);
	for (let k = 0; k < tables && 28 + 16 * k + 16 <= PAGE_SIZE; k++) {
		const at = 28 + 16 * k;
		if (v.getUint32(at, true) !== type) continue;
		const first = v.getUint32(at + 8, true);
		const last = v.getUint32(at + 12, true);
		const rows: Uint8Array[] = [];
		const seen = new Set<number>();
		for (let p = first; p > 0 && p < pages && !seen.has(p); ) {
			seen.add(p);
			const base = p * PAGE_SIZE;
			const isIndex = (pdb[base + 0x1b] & 0x40) !== 0;
			if (!isIndex && v.getUint32(base + 8, true) === type) rows.push(...pageRows(pdb, v, base));
			if (p === last) break;
			p = v.getUint32(base + 12, true);
		}
		return rows;
	}
	return [];
}

function pageRows(pdb: Uint8Array, v: DataView, base: number): Uint8Array[] {
	const packed = pdb[base + 0x18] | (pdb[base + 0x19] << 8) | (pdb[base + 0x1a] << 16);
	const slots = packed & 0x1fff;
	const used = v.getUint16(base + 0x1e, true);
	const offsets: { offset: number; live: boolean }[] = [];
	for (let g = 0; g * 16 < slots; g++) {
		const groupEnd = base + PAGE_SIZE - g * ROW_GROUP_BYTES;
		const flags = v.getUint16(groupEnd - 4, true);
		for (let s = 0; s < Math.min(16, slots - g * 16); s++) {
			offsets.push({ offset: v.getUint16(groupEnd - 6 - 2 * s, true), live: ((flags >> s) & 1) === 1 });
		}
	}
	const starts = [...new Set(offsets.map((o) => o.offset))].sort((a, b) => a - b);
	const rows: Uint8Array[] = [];
	for (const o of offsets) {
		if (!o.live) continue;
		const end = starts.find((s) => s > o.offset) ?? used;
		if (end <= o.offset || PAGE_HEADER + end > PAGE_SIZE) continue;
		rows.push(pdb.slice(base + PAGE_HEADER + o.offset, base + PAGE_HEADER + end));
	}
	return rows;
}

export interface HistoryEntry {
	trackId: number;
	playlistId: number;
	entryIndex: number;
	raw: Uint8Array;
}

/** The history playlists (raw rows) and their entries a player wrote. */
export function readHistory(pdb: Uint8Array): { playlists: Uint8Array[]; entries: HistoryEntry[] } {
	const entries = readTableRows(pdb, Table.historyEntries)
		.filter((r) => r.length >= 12)
		.map((raw) => {
			const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
			return { trackId: v.getUint32(0, true), playlistId: v.getUint32(4, true), entryIndex: v.getUint32(8, true), raw };
		});
	return { playlists: readTableRows(pdb, Table.historyPlaylists), entries };
}

/** A history entry row: track id, history playlist id, position, little-endian. */
export function historyEntryRow(e: { trackId: number; playlistId: number; entryIndex: number }): RowBuilder {
	return () => {
		const out = new Uint8Array(12);
		const v = new DataView(out.buffer);
		v.setUint32(0, e.trackId, true);
		v.setUint32(4, e.playlistId, true);
		v.setUint32(8, e.entryIndex, true);
		return out;
	};
}

/**
 * A hash of everything in a stick's database except the history: the tables a
 * player never writes. Players append history in place, rekordbox rewrites the
 * lot, so a matching fingerprint with a different file means "the player wrote
 * history", not "something else rewrote the stick".
 */
export function contentFingerprint(pdb: Uint8Array): string {
	const h = new Bun.CryptoHasher('sha1');
	for (const type of [Table.tracks, Table.artists, Table.albums, Table.artwork, Table.playlistTree, Table.playlistEntries]) {
		const rows = readTableRows(pdb, type);
		h.update(`${type}:${rows.length};`);
		for (const r of rows) {
			h.update(`${r.length}:`);
			h.update(r);
		}
	}
	return h.digest('hex');
}
