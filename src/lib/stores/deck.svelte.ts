import { DEFAULT_SPAN_INDEX, ZOOM_SPANS_MS } from '$lib/deck/geometry';
import { decodeDeckWave, type DeckWave } from '$lib/deck/waveform';
import type { DeckTrack } from '$lib/deck/types';
import { deckKey, latest, pollDelay } from '$lib/deck/latest';
import { canDecode, decodeForDeck, type DecodedAudio } from '$lib/deck/decoded';
import { player } from '$lib/stores/player.svelte';
import { barOneAt, double as doubleGrid, halve as halveGrid, nudge as nudgeGrid, specOf, toDeckGrid, withBpm } from '$lib/deck/gridEdit';
import { history, saver, type EditState } from '$lib/deck/editHistory';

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
	/** The last grid save failed; shown in the deck's status. */
	saveError = $state(false);
	canUndo = $state(false);
	private undoSteps = history(20);
	private burstOpen = false;
	private burstTimer: ReturnType<typeof setTimeout> | null = null;
	private saves = saver((fileId, s) => this.send(fileId, s));

	get spanMs() { return ZOOM_SPANS_MS[this.spanIndex]; }
	get canEdit() { return !!this.track?.editable && !!this.track.fileId; }

	// ---- Grid edits: applied here at once, saved after a pause ----

	private here() { return player.preciseTime() * 1000; }
	private spec() { return this.track?.grid ? specOf(this.track.grid) : null; }

	private current(): EditState {
		const t = this.track!;
		return { spec: t.edit && t.grid ? specOf(t.grid) : null, kind: t.edit };
	}

	/** Apply locally now, save after a pause. A burst (drag, held key) is one undo step. */
	private apply(next: EditState, burst = false) {
		if (!this.canEdit) return;
		if (!burst || !this.burstOpen) { this.undoSteps.push(this.current()); this.canUndo = true; }
		if (burst) {
			this.burstOpen = true;
			if (this.burstTimer) clearTimeout(this.burstTimer);
			this.burstTimer = setTimeout(() => (this.burstOpen = false), 400);
		} else this.burstOpen = false;
		this.show(next);
		this.saves.schedule(this.track!.fileId!, { ...next, trackId: this.track!.trackId });
	}

	private show(s: EditState) {
		const t = this.track!;
		this.track = { ...t, edit: s.kind, grid: s.spec ? toDeckGrid(s.spec, 'edit') : t.base, gridUnsure: s.spec ? false : t.gridUnsure };
	}

	private async send(fileId: string, s: EditState) {
		const trackId = s.trackId ?? this.track?.trackId;
		if (!trackId) return;
		const url = `/api/deck/track/${encodeURIComponent(trackId)}/grid`;
		try {
			const r = s.spec
				? await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId, spec: s.spec, kind: s.kind }) })
				: await fetch(`${url}?file=${encodeURIComponent(fileId)}`, { method: 'DELETE' });
			this.saveError = !r.ok;
			// Take the server's view only if it's still this file and nothing newer is waiting.
			if (r.ok) {
				const t = (await r.json()) as DeckTrack;
				if (this.track?.trackId === trackId && this.track.fileId === fileId && !this.saves.pending(fileId)) this.track = t;
			}
		} catch {
			this.saveError = true;
		}
	}

	nudge(ms: number, burst = true) { const s = this.spec(); if (s) this.apply({ spec: nudgeGrid(s, ms), kind: 'edited' }, burst); }
	halve() { const s = this.spec(); const n = s && halveGrid(s, this.here()); if (n) this.apply({ spec: n, kind: 'edited' }); }
	double() { const s = this.spec(); const n = s && doubleGrid(s, this.here()); if (n) this.apply({ spec: n, kind: 'edited' }); }
	/** False when the tempo is refused (outside 20–400 BPM, or not a number). */
	setBpm(bpm: number): boolean {
		if (!this.canEdit) return false;
		const n = withBpm(this.spec(), bpm, this.here());
		if (!n) return false;
		this.apply({ spec: n, kind: 'edited' });
		return true;
	}
	barOneHere() { const s = this.spec(); if (s) this.apply({ spec: barOneAt(s, this.here()), kind: 'edited' }); }
	confirm() { const s = this.spec(); if (s && !this.track?.edit) this.apply({ spec: s, kind: 'confirmed' }); }
	revert() { if (this.track?.edit) this.apply({ spec: null, kind: null }); }
	undo() {
		const prev = this.undoSteps.pop();
		this.canUndo = this.undoSteps.size > 0;
		this.burstOpen = false;
		if (!prev || !this.canEdit) return;
		this.show(prev);
		this.saves.schedule(this.track!.fileId!, { ...prev, trackId: this.track!.trackId });
	}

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
			// Pending saves go out for the track they belong to; undo is per track.
			void this.saves.flush();
			this.undoSteps.clear();
			this.canUndo = false;
			this.saveError = false;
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
			// A reload of the same track mustn't undo an edit that hasn't saved yet.
			const local = this.track;
			this.track = t.fileId && this.saves.pending(t.fileId) && local?.fileId === t.fileId ? { ...t, grid: local.grid, edit: local.edit, gridUnsure: local.gridUnsure } : t;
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
