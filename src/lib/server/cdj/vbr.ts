/**
 * The seek index rekordbox writes for MP3s (PVBR), so a player can jump into a
 * variable-bitrate file without scanning it. Worked out against rekordbox's own
 * files (scripts/waveform-calibrate.ts) and equal to them byte for byte
 * (scripts/verify-vbr.ts):
 *
 * - 400 big-endian u32 byte offsets (from the end of the ID3 tag, as `mp3Frames`
 *   counts them). Entry i is the frame at (i + 1)/400 of the way through,
 *   backed off by the 8 priming frames rekordbox also uses for cue seek hints.
 *   Only for variable-bitrate files (a Xing header): a constant-bitrate file's
 *   offsets are zero, since a player can compute any position.
 * - Then the track's length in samples, every frame counted.
 *
 * Other formats get the all-zero table rekordbox writes for them.
 */
import { readFileSync } from 'node:fs';
import { mp3Frames } from './mp3';

const ENTRIES = 400;
const PRIMING_FRAMES = 8;

export function vbrIndex(path: string): Uint8Array {
	const out = new Uint8Array(4 * (ENTRIES + 1));
	let frames = null;
	try {
		frames = path.toLowerCase().endsWith('.mp3') ? mp3Frames(path) : null;
	} catch {
		// Unreadable: the player scans the file instead.
	}
	if (!frames) return out;
	const v = new DataView(out.buffer);
	const n = frames.offsets.length;
	v.setUint32(4 * ENTRIES, n * frames.samplesPerFrame);
	if (!isVbr(path)) return out;
	for (let i = 0; i < ENTRIES; i++) {
		const k = Math.min(n - 1, Math.max(0, Math.floor(((i + 1) * n) / ENTRIES) - PRIMING_FRAMES));
		v.setUint32(4 * i, frames.offsets[k]);
	}
	return out;
}

/** Whether the first frame carries a Xing header (LAME writes "Info" there for constant bitrate). */
function isVbr(path: string): boolean {
	const d = readFileSync(path);
	let pos = 0;
	if (d.subarray(0, 3).toString('latin1') === 'ID3') pos = 10 + ((d[6] << 21) | (d[7] << 14) | (d[8] << 7) | d[9]) + (d[5] & 0x10 ? 10 : 0);
	return d.subarray(pos, pos + 200).toString('latin1').includes('Xing');
}
