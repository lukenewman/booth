/**
 * rekordbox's 16 hot cue colours: its colour code, the colour its XML export
 * gives (what Booth stores and draws) and the bytes players use. Shared by the
 * deck and the stick writer, so a colour means the same on newer players.
 */
export interface HotCueColour { code: number; rgb: [number, number, number]; bytes: [number, number, number] }
export const HOT_CUE_PALETTE: HotCueColour[] = [
	{ code: 0x01, rgb: [48, 90, 255], bytes: [0x00, 0x00, 0xff] },
	{ code: 0x05, rgb: [80, 180, 255], bytes: [0x00, 0x70, 0xff] },
	{ code: 0x09, rgb: [0, 224, 255], bytes: [0x00, 0xe0, 0xff] },
	{ code: 0x0e, rgb: [31, 163, 146], bytes: [0x00, 0xff, 0xa3] },
	{ code: 0x12, rgb: [16, 177, 118], bytes: [0x00, 0xff, 0x47] },
	{ code: 0x16, rgb: [40, 226, 20], bytes: [0x1a, 0xff, 0x00] },
	{ code: 0x1a, rgb: [165, 225, 22], bytes: [0x80, 0xff, 0x00] },
	{ code: 0x1e, rgb: [180, 190, 4], bytes: [0xe6, 0xff, 0x00] },
	{ code: 0x20, rgb: [195, 175, 4], bytes: [0xff, 0xe8, 0x00] },
	{ code: 0x26, rgb: [224, 100, 27], bytes: [0xff, 0x5e, 0x00] },
	{ code: 0x2a, rgb: [230, 40, 40], bytes: [0xff, 0x00, 0x00] },
	{ code: 0x2d, rgb: [255, 18, 123], bytes: [0xff, 0x00, 0x45] },
	{ code: 0x31, rgb: [222, 68, 207], bytes: [0xff, 0x00, 0xa1] },
	{ code: 0x38, rgb: [180, 50, 255], bytes: [0xb3, 0x00, 0xff] },
	{ code: 0x3c, rgb: [170, 114, 255], bytes: [0x4d, 0x00, 0xff] },
	{ code: 0x3e, rgb: [100, 115, 255], bytes: [0x1a, 0x00, 0xff] },
];
