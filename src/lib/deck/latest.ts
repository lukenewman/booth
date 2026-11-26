/** Latest call wins: `begin()` before an async load, `isCurrent()` after each await. */
export function latest() {
	let seq = 0;
	return {
		begin: () => ++seq,
		isCurrent: (n: number) => n === seq,
	};
}

/** What a deck load is for: a track, or one chosen file of it. Different keys mean a different file. */
export const deckKey = (trackId: string, fileId?: string) => `${trackId}|${fileId ?? ''}`;

const POLL_MS = [3000, 3000, 5000, 10000];
/** How long to wait before asking again for a track still being analysed: backs off to 30 s. */
export const pollDelay = (attempt: number) => POLL_MS[attempt] ?? 30000;
