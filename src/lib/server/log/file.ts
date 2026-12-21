/**
 * The log's two files (BOO-353). Neither can pass `maxBytes`: the size on disk is
 * looked at before every write, and a line that wouldn't fit moves the file over
 * the old one first. Lines are written at once, so the last one before a crash is
 * there and none pile up in memory. Nothing here throws.
 */
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const RETRY_MS = 60_000;

const sizeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

/** The newest `bytes` of a file, from the start of a line; '' if there's none. */
export function tail(path: string, bytes: number): Buffer {
	let fd: number;
	try {
		fd = openSync(path, 'r');
	} catch {
		return Buffer.alloc(0);
	}
	try {
		const size = fstatSync(fd).size;
		const from = Math.max(0, size - bytes);
		const buf = Buffer.alloc(size - from);
		const got = buf.subarray(0, readSync(fd, buf, 0, buf.length, from));
		return from === 0 ? got : got.subarray(got.indexOf(10) + 1);
	} finally {
		closeSync(fd);
	}
}

export function oldLogPath(path: string): string {
	return path.replace(/(\.log)?$/, '.old.log');
}

export function createLogFile(o: { path: string; maxBytes?: number; now?: () => number }) {
	const max = o.maxBytes ?? 1024 * 1024;
	const now = o.now ?? Date.now;
	const old = oldLogPath(o.path);
	let retryAt = -Infinity;
	let checkedOld = false;

	/** Down to its newest end, for a file left oversized by something else. */
	function trim(path: string): void {
		const end = tail(path, max);
		writeFileSync(`${path}.tmp`, end, { mode: 0o600 });
		renameSync(`${path}.tmp`, path);
	}

	return {
		path: o.path,
		write(line: string): void {
			if (now() < retryAt) return;
			try {
				let bytes = Buffer.from(line + '\n');
				if (bytes.length > max) bytes = Buffer.concat([bytes.subarray(0, max - 1), Buffer.from('\n')]);
				if (!checkedOld) {
					if (sizeOf(old) > max) trim(old);
					checkedOld = true;
				}
				if (sizeOf(o.path) > max) trim(o.path);
				if (sizeOf(o.path) + bytes.length > max) renameSync(o.path, old);
				try {
					appendFileSync(o.path, bytes, { mode: 0o600 });
				} catch (e) {
					if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
					mkdirSync(dirname(o.path), { recursive: true });
					appendFileSync(o.path, bytes, { mode: 0o600 });
				}
			} catch {
				retryAt = now() + RETRY_MS; // A full disk, say. Booth goes on without its log.
			}
		},
	};
}
