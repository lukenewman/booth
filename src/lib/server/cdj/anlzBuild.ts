/**
 * A track's analysis files (.DAT and .EXT) built from scratch, for players to
 * read with no rekordbox involved. Section order and header fields copy what a
 * fresh rekordbox 7 analysis holds (dumped 2026-11-24). Left out on purpose:
 * PQT2, the extended grid (players fall back to PQTZ; the spike drops it too),
 * cue entries (cues are later work, the lists are written empty), and the .2EX
 * file, which only the CDJ-3000 reads.
 */
import { beatGridSection, pathSection, type BeatGrid } from './anlz';
import type { Waveforms } from '../analysis/waveform';

export interface TrackAnalysisFiles {
	dat: Uint8Array;
	ext: Uint8Array;
}

/** fourcc, header length, total length, then the header's u32 fields, then the body. */
function section(tag: string, fields: number[], body: Uint8Array = new Uint8Array(0), headerLen = 12 + 4 * fields.length): Uint8Array {
	const out = new Uint8Array(headerLen + body.length);
	const v = new DataView(out.buffer);
	for (let k = 0; k < 4; k++) out[k] = tag.charCodeAt(k);
	v.setUint32(4, headerLen);
	v.setUint32(8, out.length);
	fields.forEach((f, k) => v.setUint32(12 + 4 * k, f));
	out.set(body, headerLen);
	return out;
}

function file(sections: Uint8Array[]): Uint8Array {
	const header = new Uint8Array(28);
	header.set([0x50, 0x4d, 0x41, 0x49]); // PMAI
	const v = new DataView(header.buffer);
	v.setUint32(4, 28);
	v.setUint32(12, 1);
	v.setUint32(16, 0x00010000);
	v.setUint32(20, 0x00010000);
	const total = 28 + sections.reduce((n, s) => n + s.length, 0);
	v.setUint32(8, total);
	const out = new Uint8Array(total);
	out.set(header);
	let at = 28;
	for (const s of sections) {
		out.set(s, at);
		at += s.length;
	}
	return out;
}

/** The two empty cue lists rekordbox writes: hot cues, then memory cues. */
const emptyCues = () => [section('PCOB', [1, 0, 0xffffffff]), section('PCOB', [0, 0, 0xffffffff])];
const emptyExtendedCues = () => [section('PCO2', [1, 0]), section('PCO2', [0, 0])];

/** The sections buildAnalysisFiles writes into each file, as section tags. */
export const BUILT_SECTIONS = {
	dat: ['PCOB', 'PPTH', 'PQTZ', 'PVBR', 'PWAV', 'PWV2'],
	ext: ['PCO2', 'PCOB', 'PPTH', 'PWV3', 'PWV4', 'PWV5'],
} as const;

export function buildAnalysisFiles(a: {
	usbPath: string;
	beats: BeatGrid['beats'];
	waveforms: Waveforms;
	/** PVBR body (vbrIndex): 401 u32s. */
	vbr: Uint8Array;
}): TrackAnalysisFiles {
	const w = a.waveforms;
	const path = pathSection(a.usbPath);
	const dat = file([
		path,
		section('PVBR', [0], a.vbr),
		beatGridSection(a.beats),
		section('PWAV', [w.preview.length, 0x00010000], w.preview),
		section('PWV2', [w.tiny.length, 0x00010000], w.tiny),
		...emptyCues(),
	]);
	const ext = file([
		path,
		section('PWV3', [1, w.detail.length, 0x00960000], w.detail),
		...emptyCues(),
		...emptyExtendedCues(),
		section('PWV5', [2, w.colorDetail.length / 2, 0x00960305], w.colorDetail),
		section('PWV4', [6, w.colorPreview.length / 6, 0], w.colorPreview),
	]);
	return { dat, ext };
}
