/**
 * Musical keys in one spelling: rekordbox's ("Am", "F#", "Bbm"), which is what
 * the library already shows. Shared by the detector, the resolver and the UI.
 */

export interface MusicalKey {
	/** Pitch class of the tonic, C = 0. */
	pc: number;
	mode: 'maj' | 'min';
}

/** Whose key a track shows (BOO-143): Booth's analysis, rekordbox's, or the file's key tag. */
export type KeyProvider = 'booth' | 'rekordbox' | 'tag';

export interface ResolvedKey {
	key: string;
	provider: KeyProvider;
}

const NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const NOTES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACCIDENTAL: Record<string, number> = { '#': 1, '♯': 1, b: -1, '♭': -1, '': 0 };

export function keyName(k: MusicalKey): string {
	return NAMES[((k.pc % 12) + 12) % 12] + (k.mode === 'min' ? 'm' : '');
}

/**
 * A key as files and other apps write it: note names ("F#m", "Bbmin", "C major"),
 * Camelot ("8A") or Open Key ("1m"). Null for anything else; a tag is free text.
 */
export function parseKey(raw: string | null | undefined): MusicalKey | null {
	const s = raw?.trim();
	if (!s) return null;
	let m = /^(\d{1,2})\s*([ABab])$/.exec(s);
	if (m) {
		const n = Number(m[1]);
		if (n < 1 || n > 12) return null;
		const minor = (9 + 7 * (n - 8)) % 12; // 8A = A minor; each step is a fifth up
		const pc = ((minor % 12) + 12) % 12;
		return m[2].toUpperCase() === 'A' ? { pc, mode: 'min' } : { pc: (pc + 3) % 12, mode: 'maj' };
	}
	m = /^(\d{1,2})\s*([mdMD])$/.exec(s);
	if (m) {
		const n = Number(m[1]);
		if (n < 1 || n > 12) return null;
		return m[2].toLowerCase() === 'd' ? { pc: (7 * (n - 1)) % 12, mode: 'maj' } : { pc: (9 + 7 * (n - 1)) % 12, mode: 'min' };
	}
	m = /^([A-Ga-g])\s*([#b♯♭]?)\s*(.*)$/.exec(s);
	if (!m) return null;
	const pc = (NOTES[m[1].toUpperCase()] + ACCIDENTAL[m[2]] + 12) % 12;
	const rest = m[3].trim().toLowerCase();
	if (['m', 'min', 'minor', 'mi', '-'].includes(rest)) return { pc, mode: 'min' };
	if (['', 'maj', 'major', 'ma'].includes(rest)) return { pc, mode: 'maj' };
	return null;
}

export function keyProviderLabel(provider: KeyProvider): string {
	switch (provider) {
		case 'booth':
			return "from Booth's analysis";
		case 'rekordbox':
			return 'from rekordbox';
		case 'tag':
			return 'from file tag';
	}
}
