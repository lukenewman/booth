import { DEFAULT_SPAN_INDEX, ZOOM_SPANS_MS } from '$lib/deck/geometry';
import { decodeDeckWave, type DeckWave } from '$lib/deck/waveform';
import type { DeckTrack } from '$lib/deck/types';
import { deckKey, latest, pollDelay } from '$lib/deck/latest';
import { canDecode, decodeForDeck, type DecodedAudio } from '$lib/deck/decoded';
import { player } from '$lib/stores/player.svelte';

const OPEN_KEY = 'booth.deck.open';
const readOpen = () => { try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } };
const waveCache = new Map<string, DeckWave>(); // by waveformUrl; small, a session's worth

class DeckStore {
	available = $state(true);
	open = $state(readOpen());
	track = $state<DeckTrack | null>(null);
	wave = $state<DeckWave | null>(null);
	spanIndex = $state(DEFAULT_SPAN_INDEX);
	/** The track's audio decoded in the browser, for zoom past the stored waveform. */
	decoded = $state<DecodedAudio | null>(null);
	decodeState = $state<'idle' | 'loading' | 'ready' | 'failed'>('idle');
	private decodeAbort: AbortController | null = null;
	private guard = latest();
	private poll: ReturnType<typeof setTimeout> | null = null;
	private key = '';
	private pollAttempt = 0;

	get spanMs() { return ZOOM_SPANS_MS[this.spanIndex]; }

	/** Start decoding the playing track once, the first time a view needs it. A failure isn't retried for this track. */
	ensureDecoded() {
		if (this.decodeState !== 'idle') return;
		const np = player.nowPlaying;
		if (!np) return;
		// A long mix would take gigabytes to decode; it stays on the stored waveform.
		if (!canDecode(this.track?.durationMs)) {
			this.decodeState = 'failed';
			return;
		}
		const url = np.streamUrl ?? `/api/stream/${encodeURIComponent(np.trackId)}`;
		const ctrl = new AbortController();
		this.decodeAbort = ctrl;
		this.decodeState = 'loading';
		decodeForDeck(url, ctrl.signal).then(
			(d) => {
				if (ctrl.signal.aborted) return;
				this.decoded = d;
				this.decodeState = 'ready';
			},
			() => {
				if (!ctrl.signal.aborted) this.decodeState = 'failed';
			},
		);
	}

	private dropDecoded() {
		this.decodeAbort?.abort();
		this.decodeAbort = null;
		this.decoded = null;
		this.decodeState = 'idle';
	}

	toggle() {
		this.open = !this.open;
		try { localStorage.setItem(OPEN_KEY, this.open ? '1' : '0'); } catch { /* private window */ }
	}
	zoomIn() { this.spanIndex = Math.min(ZOOM_SPANS_MS.length - 1, this.spanIndex + 1); }
	zoomOut() { this.spanIndex = Math.max(0, this.spanIndex - 1); }

	async load(trackId: string, fileId?: string) {
		const mine = this.guard.begin();
		if (this.poll) { clearTimeout(this.poll); this.poll = null; }
		const key = deckKey(trackId, fileId);
		if (key !== this.key) {
			this.key = key;
			this.pollAttempt = 0;
			this.track = null;
			this.wave = null;
			this.dropDecoded();
		}
		try {
			const q = fileId ? `?file=${encodeURIComponent(fileId)}` : '';
			const r = await fetch(`/api/deck/track/${encodeURIComponent(trackId)}${q}`);
			if (!this.guard.isCurrent(mine)) return;
			if (r.status === 404 && !r.headers.get('content-type')?.includes('json')) { this.available = false; return; }
			if (!r.ok) return;
			const t = (await r.json()) as DeckTrack;
			if (!this.guard.isCurrent(mine)) return;
			this.track = t;
			if (!t.waveformUrl) this.wave = null;
			else {
				let w = waveCache.get(t.waveformUrl);
				if (!w) {
					const wr = await fetch(t.waveformUrl);
					if (!wr.ok) return;
					w = decodeDeckWave(new Uint8Array(await wr.arrayBuffer()));
					waveCache.set(t.waveformUrl, w);
				}
				if (this.guard.isCurrent(mine)) this.wave = w;
			}
			// Waiting on analysis: look again until it lands, less often the longer it takes.
			if (t.status === 'pending') this.poll = setTimeout(() => this.load(trackId, fileId), pollDelay(this.pollAttempt++));
		} catch {
			/* offline: keep what we had */
		}
	}
}
export const deck = new DeckStore();
