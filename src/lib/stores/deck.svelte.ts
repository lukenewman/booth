import { DEFAULT_SPAN_INDEX, ZOOM_SPANS_MS } from '$lib/deck/geometry';
import { decodeDeckWave, type DeckWave } from '$lib/deck/waveform';
import type { DeckTrack } from '$lib/deck/types';
import { latest } from '$lib/deck/latest';

const OPEN_KEY = 'booth.deck.open';
const readOpen = () => { try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } };
const waveCache = new Map<string, DeckWave>(); // by waveformUrl; small, a session's worth

class DeckStore {
	available = $state(true);
	open = $state(readOpen());
	track = $state<DeckTrack | null>(null);
	wave = $state<DeckWave | null>(null);
	spanIndex = $state(DEFAULT_SPAN_INDEX);
	private guard = latest();
	private poll: ReturnType<typeof setTimeout> | null = null;

	get spanMs() { return ZOOM_SPANS_MS[this.spanIndex]; }

	toggle() {
		this.open = !this.open;
		try { localStorage.setItem(OPEN_KEY, this.open ? '1' : '0'); } catch { /* private window */ }
	}
	zoomIn() { this.spanIndex = Math.min(ZOOM_SPANS_MS.length - 1, this.spanIndex + 1); }
	zoomOut() { this.spanIndex = Math.max(0, this.spanIndex - 1); }

	async load(trackId: string, fileId?: string) {
		const mine = this.guard.begin();
		if (this.poll) { clearTimeout(this.poll); this.poll = null; }
		if (this.track?.trackId !== trackId) { this.track = null; this.wave = null; }
		try {
			const q = fileId ? `?file=${encodeURIComponent(fileId)}` : '';
			const r = await fetch(`/api/deck/track/${encodeURIComponent(trackId)}${q}`);
			if (!this.guard.isCurrent(mine)) return;
			if (r.status === 404 && !r.headers.get('content-type')?.includes('json')) { this.available = false; return; }
			if (!r.ok) return;
			const t = (await r.json()) as DeckTrack;
			if (!this.guard.isCurrent(mine)) return;
			this.track = t;
			if (t.waveformUrl) {
				let w = waveCache.get(t.waveformUrl);
				if (!w) {
					const wr = await fetch(t.waveformUrl);
					if (!wr.ok) return;
					w = decodeDeckWave(new Uint8Array(await wr.arrayBuffer()));
					waveCache.set(t.waveformUrl, w);
				}
				if (this.guard.isCurrent(mine)) this.wave = w;
			}
			// Waiting on analysis: look again until it lands.
			if (t.status === 'pending') this.poll = setTimeout(() => this.load(trackId, fileId), 3000);
		} catch {
			/* offline: keep what we had */
		}
	}
}
export const deck = new DeckStore();
