import { DEFAULT_SPAN_INDEX, ZOOM_SPANS_MS } from '$lib/deck/geometry';
import { decodeDeckWave, type DeckWave } from '$lib/deck/waveform';
import type { DeckCue, DeckTrack } from '$lib/deck/types';
import { deckKey, latest, pollDelay } from '$lib/deck/latest';
import { canDecode, decodeForDeck, type DecodedAudio } from '$lib/deck/decoded';
import { player } from '$lib/stores/player.svelte';
import { barOneAt, double as doubleGrid, halve as halveGrid, nudge as nudgeGrid, placedBarOne, specOf, toDeckGrid, withBpm } from '$lib/deck/gridEdit';
import { history, saver, type EditState } from '$lib/deck/editHistory';
import { addMemory, cueAt, deleteCue as dropCue, hotCue as findHot, moveCue, placeMs, recolourCue as recolour, renameCue as rename, setHot, type CueRef } from '$lib/deck/cueEdit';
import { refreshPrep } from '$lib/deck/prep';

const OPEN_KEY = 'booth.deck.open';
const COMPARE_KEY = 'booth.deck.compare';
const readFlag = (key: string) => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };
const saveFlag = (key: string, on: boolean) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* private window */ } };
const waveCache = new Map<string, DeckWave>(); // by waveformUrl; small, a session's worth

/** Booth's cue set as a save carries it; `source` other than 'booth' means "no Booth set" (rekordbox's show). */
interface CueState { cues: DeckCue[]; source: DeckTrack['cueSource']; trackId?: string }
type Step = { grid: EditState } | { cues: CueState };

class DeckStore {
	available = $state(true);
	open = $state(readFlag(OPEN_KEY));
	/** Compare mode: Booth's and rekordbox's grids drawn together, with a strip to pick one. */
	compare = $state(readFlag(COMPARE_KEY));
	/** Which grid the click follows (Task 4): the one showing, or one of the two candidates. */
	hear = $state<'shown' | 'booth' | 'rekordbox'>('shown');
	/** Clicking along with the heard grid. Off again when the track changes or compare closes. */
	click = $state(false);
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
	/** The last save (grid, cues or ready mark) failed; shown in the deck's status. */
	saveError = $state(false);
	canUndo = $state(false);
	readyBusy = $state(false);
	private undoSteps = history<Step>(20);
	private burstOpen = false;
	private burstTimer: ReturnType<typeof setTimeout> | null = null;
	private gridSaves = saver<EditState>((fileId, s, seq) => this.sendGrid(fileId, s, seq));
	private cueSaves = saver<CueState>((fileId, s, seq) => this.sendCues(fileId, s, seq));

	get spanMs() { return ZOOM_SPANS_MS[this.spanIndex]; }
	get canEdit() { return !!this.track?.editable && !!this.track.fileId; }

	// ---- Grid and cue edits: applied here at once, saved after a pause ----

	private here() { return player.preciseTime() * 1000; }
	/** Where you last put bar 1 on this file, moved along by nudges. */
	private barOne: { fileId: string; ms: number } | null = null;
	/** What a tempo change turns around: your bar 1 while the grid still has it, else the playhead. */
	private pivot() {
		const b = this.barOne && this.barOne.fileId === this.track?.fileId ? this.barOne.ms : null;
		return placedBarOne(this.spec(), b) ?? this.here();
	}
	private spec() { return this.track?.grid ? specOf(this.track.grid) : null; }

	private current(): EditState {
		const t = this.track!;
		return { spec: t.edit && t.grid ? specOf(t.grid) : null, kind: t.edit, base: t.edit ? t.editBase ?? undefined : undefined };
	}

	private step(s: Step, burst: boolean) {
		if (!burst || !this.burstOpen) { this.undoSteps.push(s); this.canUndo = true; }
		if (burst) {
			this.burstOpen = true;
			if (this.burstTimer) clearTimeout(this.burstTimer);
			this.burstTimer = setTimeout(() => (this.burstOpen = false), 400);
		} else this.burstOpen = false;
	}

	/** Apply a grid change locally now, save after a pause. A burst (drag, held key) is one undo step. */
	private apply(next: EditState, burst = false) {
		if (!this.canEdit) return;
		this.step({ grid: this.current() }, burst);
		this.showGrid(next);
		this.gridSaves.schedule(this.track!.fileId!, { ...next, trackId: this.track!.trackId });
	}

	private showGrid(s: EditState) {
		const t = this.track!;
		// Whose grid an edit is on, as the grid route saves it: the pick's, else whatever was showing.
		const editBase = s.spec ? s.base ?? (t.base?.source === 'rekordbox' ? 'rekordbox' : t.base ? 'booth' : null) : null;
		const next = { ...t, edit: s.kind, editBase, grid: s.spec ? toDeckGrid(s.spec, 'edit') : t.base, gridUnsure: s.spec ? false : t.gridUnsure };
		this.track = { ...next, prep: refreshPrep(next) };
	}

	/** A cue change: the first one copies what's shown (rekordbox's) over, since `cues` is the shown list with the change. */
	private applyCues(cues: DeckCue[]) {
		if (!this.canEdit) return;
		const t = this.track!;
		this.step({ cues: { cues: t.cues, source: t.cueSource } }, false);
		this.showCues({ cues, source: 'booth' });
		this.cueSaves.schedule(t.fileId!, { cues, source: 'booth', trackId: t.trackId });
	}

	private showCues(s: CueState) {
		const t = this.track!;
		const next = { ...t, cues: s.cues, cueSource: s.source };
		this.track = { ...next, prep: refreshPrep(next) };
	}

	private pending(fileId: string) { return this.gridSaves.pending(fileId) || this.cueSaves.pending(fileId); }

	/** Take the server's answer only if it's still this file, this save is the newest, and nothing newer waits. */
	private async accept(r: Response, trackId: string, fileId: string, latest: boolean) {
		this.saveError = !r.ok;
		if (!r.ok || !latest) return;
		const t = (await r.json()) as DeckTrack;
		if (this.track?.trackId === trackId && this.track.fileId === fileId && !this.pending(fileId)) this.track = t;
	}

	// keepalive lets a save started on page hide finish (BOO-157); bodies are far under its 64 KB limit.
	private async sendGrid(fileId: string, s: EditState, seq: number) {
		const trackId = s.trackId ?? this.track?.trackId;
		if (!trackId) return;
		const url = `/api/deck/track/${encodeURIComponent(trackId)}/grid`;
		try {
			const r = s.spec
				? await fetch(url, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId, spec: s.spec, kind: s.kind, ...(s.base ? { base: s.base } : {}) }) })
				: await fetch(`${url}?file=${encodeURIComponent(fileId)}`, { method: 'DELETE', keepalive: true });
			await this.accept(r, trackId, fileId, this.gridSaves.isLatest(fileId, seq));
		} catch {
			this.saveError = true;
		}
	}

	private async sendCues(fileId: string, s: CueState, seq: number) {
		const trackId = s.trackId ?? this.track?.trackId;
		if (!trackId) return;
		const url = `/api/deck/track/${encodeURIComponent(trackId)}/cues`;
		try {
			// Back to no Booth set (undoing the first edit): rekordbox's cues show again.
			const r = s.source === 'booth'
				? await fetch(url, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId, cues: s.cues }) })
				: await fetch(`${url}?file=${encodeURIComponent(fileId)}`, { method: 'DELETE', keepalive: true });
			await this.accept(r, trackId, fileId, this.cueSaves.isLatest(fileId, seq));
		} catch {
			this.saveError = true;
		}
	}

	nudge(ms: number, burst = true) {
		const s = this.spec();
		if (!s) return;
		if (this.barOne) this.barOne = { ...this.barOne, ms: this.barOne.ms + ms };
		this.apply({ spec: nudgeGrid(s, ms), kind: 'edited' }, burst);
	}
	halve() { const s = this.spec(); const n = s && halveGrid(s, this.pivot()); if (n) this.apply({ spec: n, kind: 'edited' }); }
	double() { const s = this.spec(); const n = s && doubleGrid(s, this.pivot()); if (n) this.apply({ spec: n, kind: 'edited' }); }
	/** False when the tempo is refused (outside 20–400 BPM, or not a number). */
	setBpm(bpm: number): boolean {
		if (!this.canEdit) return false;
		const n = withBpm(this.spec(), bpm, this.pivot());
		if (!n) return false;
		this.apply({ spec: n, kind: 'edited' });
		return true;
	}
	barOneHere() {
		const s = this.spec();
		if (!s) return;
		const ms = this.here();
		this.barOne = { fileId: this.track!.fileId!, ms };
		this.apply({ spec: barOneAt(s, ms), kind: 'edited' });
	}
	confirm() { const s = this.spec(); if (s && !this.track?.edit) this.apply({ spec: s, kind: 'confirmed' }); }
	revert() { if (this.track?.edit) this.apply({ spec: null, kind: null }); }
	/** Compare mode's "Use Booth's / rekordbox's": that grid, confirmed, as one undo step. */
	useGrid(which: 'booth' | 'rekordbox') {
		const c = this.track?.candidates?.[which];
		if (c) this.apply({ spec: specOf(c), kind: 'confirmed', base: which });
	}
	undo() {
		const prev = this.undoSteps.pop();
		this.canUndo = this.undoSteps.size > 0;
		this.burstOpen = false;
		if (!prev || !this.canEdit) return;
		const t = this.track!;
		if ('grid' in prev) {
			this.showGrid(prev.grid);
			this.gridSaves.schedule(t.fileId!, { ...prev.grid, trackId: t.trackId });
		} else {
			this.showCues(prev.cues);
			this.cueSaves.schedule(t.fileId!, { ...prev.cues, trackId: t.trackId });
		}
	}

	// ---- Cues ----

	jumpTo(ms: number) { player.seekTo(ms / 1000); }

	/** A pad: jump if it's set, else set it at the playhead (snapped to the beat unless `exact`). */
	hotCue(num: number, exact: boolean) {
		const t = this.track;
		if (!t) return;
		const set = findHot(t.cues, num);
		if (set) { this.jumpTo(set.ms); return; }
		this.applyCues(setHot(t.cues, num, placeMs(this.spec(), this.here(), exact)));
	}
	addMemoryHere(exact: boolean) {
		const t = this.track;
		if (!t) return;
		const next = addMemory(t.cues, placeMs(this.spec(), this.here(), exact));
		if (next !== t.cues) this.applyCues(next);
	}
	renameCue(ref: CueRef, name: string) { const t = this.track; if (t && cueAt(t.cues, ref) && cueAt(t.cues, ref)!.name !== name.trim()) this.applyCues(rename(t.cues, ref, name)); }
	recolourCue(ref: CueRef, rgb: DeckCue['rgb']) { const t = this.track; if (t && ref.num >= 0) this.applyCues(recolour(t.cues, ref, rgb)); }
	/** Exactly to the playhead: moving a cue is fine-tuning, so it doesn't snap. */
	moveCueHere(ref: CueRef) {
		const t = this.track;
		if (!t) return;
		const next = moveCue(t.cues, ref, placeMs(null, this.here(), true));
		if (next !== t.cues) this.applyCues(next);
	}
	deleteCue(ref: CueRef) { const t = this.track; if (t && cueAt(t.cues, ref)) this.applyCues(dropCue(t.cues, ref)); }

	/** "Mark ready": saved at once, no undo (pressing it again is the undo). */
	async toggleReady() {
		const t = this.track;
		if (!t?.fileId || !t.prep || this.readyBusy) return;
		this.readyBusy = true;
		const url = `/api/deck/track/${encodeURIComponent(t.trackId)}/ready`;
		try {
			const r = t.prep.marked
				? await fetch(`${url}?file=${encodeURIComponent(t.fileId)}`, { method: 'DELETE' })
				: await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId: t.fileId }) });
			this.saveError = !r.ok;
			if (r.ok) {
				const fresh = (await r.json()) as DeckTrack;
				// Keep local edits still waiting to save; take only the mark.
				if (this.track?.trackId === t.trackId && this.track.fileId === t.fileId && fresh.prep) this.track = { ...this.track, prep: refreshPrep({ ...this.track, prep: fresh.prep }) };
			}
		} catch {
			this.saveError = true;
		} finally {
			this.readyBusy = false;
		}
	}

	/** On page hide: send what's waiting now (keepalive lets it finish after the page goes). */
	flushNow() { void this.gridSaves.flush(); void this.cueSaves.flush(); }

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
		saveFlag(OPEN_KEY, this.open);
	}
	toggleCompare() {
		this.compare = !this.compare;
		saveFlag(COMPARE_KEY, this.compare);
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
			void this.gridSaves.flush();
			void this.cueSaves.flush();
			this.undoSteps.clear();
			// The new track's first burst gets its own undo step (BOO-157).
			this.burstOpen = false;
			if (this.burstTimer) { clearTimeout(this.burstTimer); this.burstTimer = null; }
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
			const waiting = !!t.fileId && local?.fileId === t.fileId && this.pending(t.fileId);
			this.track = waiting && local ? { ...t, grid: local.grid, edit: local.edit, editBase: local.editBase, gridUnsure: local.gridUnsure, cues: local.cues, cueSource: local.cueSource, prep: local.prep } : t;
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
