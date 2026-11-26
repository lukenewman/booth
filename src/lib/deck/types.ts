/** Every time here is in ms on the audio element's time base. */
export interface DeckGrid {
	periodMs: number;
	/** The first beat at or after zero. */
	firstBeatMs: number;
	/** 1–4: that beat's place in its bar (1 = a bar line). */
	firstBeatInBar: number;
	/** To two decimals, as shown. */
	bpm: number;
	source: 'booth' | 'rekordbox';
}

export interface DeckCue {
	ms: number;
	/** 0–7 hot cues A–H, -1 memory. */
	num: number;
	name: string;
	rgb: [number, number, number] | null;
}

export type DeckStatus = 'ok' | 'no_pulse' | 'no_grid' | 'failed' | 'pending' | 'missing' | 'no_file';

export interface DeckTrack {
	trackId: string;
	fileId: string | null;
	durationMs: number | null;
	status: DeckStatus;
	grid: DeckGrid | null;
	cues: DeckCue[];
	cueSource: 'rekordbox' | null;
	/** Null until the file has stored waveforms. Changes when the analysis does, so it can be cached forever. */
	waveformUrl: string | null;
}
