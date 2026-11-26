/**
 * Stored waveforms as the page gets them: the 400-column overview and the
 * 150-a-second detail, the blue forms the XDJ-700 draws. Column bytes are
 * rekordbox's PWAV/PWV3 encoding.
 */
export interface DeckWave {
	preview: Uint8Array;
	detail: Uint8Array;
	columnsPerSecond: 150;
}

export const columnHeight = (b: number) => b & 0x1f;
export const columnWhiteness = (b: number) => b >> 5;

export function encodeDeckWave(preview: Uint8Array, detail: Uint8Array): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(4 + preview.length + detail.length);
	new DataView(out.buffer).setUint32(0, preview.length);
	out.set(preview, 4);
	out.set(detail, 4 + preview.length);
	return out;
}

export function decodeDeckWave(bytes: Uint8Array): DeckWave {
	const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
	return { preview: bytes.slice(4, 4 + n), detail: bytes.slice(4 + n), columnsPerSecond: 150 };
}
