# Sync to stick, milestone 1: Booth's analysis — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Booth makes its own tempo, beat grid, waveforms and MP3 seek index for every library file, in the background, stores them per audio file, shows Booth's tempo by default (rekordbox's by choice), and can write complete analysis files a Pioneer player reads without rekordbox.

**Architecture:** One pure function analyses a file from a single decode (beat tracker → fitted grid, waveform bands, MP3 seek index). It runs in separate worker processes (the ONNX session holds ~1.6 GB and crashes Bun on teardown), fed by a DB-driven queue in the server, which is the only writer. Results live in a new `file_analysis` table keyed by `audio_file.id`, with waveform payloads as files under Booth's data folder. A from-scratch ANLZ builder turns a stored analysis into `.DAT` / `.EXT` files; milestone 2's sync engine is its consumer.

**Tech Stack:** Bun, SvelteKit, bun:sqlite, onnxruntime-node (beat_this ONNX), ffmpeg. Validation: rekordcrate (cargo) and crate-digger's Kaitai spec compiled to Python.

**Spec:** `docs/superpowers/specs/2026-11-24-sync-to-stick-design.md` (milestone 1). Read it and docs/CONTEXT.md's "CDJ USB export", "Beat grids" and "Tempo analysis" sections first.

## Global Constraints

- Work on `main`. Commit after each task with a BOO ref (BOO-116 for tempo precedence work, otherwise "P-BOO-5" in the subject) and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.
- Never touch `~/.booth/booth.db` in tests or scripts. Copy it with `sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"` (never `cp`: WAL).
- Throwaway servers run on port 5197 with `BOOTH_DB_PATH`, `BOOTH_SETTINGS_PATH`, `BOOTH_BACKUP_PATH`, `BOOTH_RECORDINGS_PATH`, `BOOTH_ANALYSIS_PATH` pointed into scratch, plus `BOOTH_NO_SYNC=1`. Kill only that server's PID, never a broad pkill (Luke's `bun dev` on 5173 must survive).
- Run only the verify scripts this plan names. Never loop over `scripts/verify-*`.
- Never write to a real USB stick. Task 5 ends at a scratch folder and stops for Luke's go-ahead.
- No new npm dependencies. ffmpeg and onnxruntime-node already exist.
- Intel Macs: no beat tracker (onnxruntime ships no Intel build here). They get waveforms, seek index and the old tempo estimate; grids are absent, and the Analysis panel says grids need an Apple Silicon Mac.
- The model (79 MB, `beat_this-final0.onnx`) is downloaded once on first analysis from a Booth GitHub release, checked by SHA-256, kept in `~/.booth/models/`. Uploading that asset is Luke's step.
- Tracks with no steady pulse get waveforms and no grid or BPM.
- Analysis setting is one library-wide value, `BOOTH_ANALYSIS_SOURCE=booth|rekordbox` in the settings file, default `booth`; the "rekordbox" option is offered only when rekordbox is connected.
- Talk to Luke at the level of the problem in reports.

## Review Focus

- **A file that disappears or changes between queueing and its turn** (unplugged drive, retag): skipped without a result; re-queued when present again; a changed file (size or mtime differs from what was analysed) is re-analysed. Test in Task 8.
- **A worker that dies mid-file** (ffmpeg crash, OOM, killed by the OS): that file is marked failed once with the error, the worker is replaced, the queue continues; a file that killed two workers is not retried until its file changes. Test in Task 8.
- **Very short, silent or pulseless tracks** (a 4-second interlude, silence, ambient): waveforms still built, grid and BPM absent, no crash in fitting or in the ANLZ builder with zero beats. Tests in Tasks 2 and 3.
- **Booth restarts mid-queue / laptop sleeps**: nothing half-written is trusted (waveform files are written to a temp name and renamed when the row commits); the queue resumes from the DB. Test in Task 8.
- **Switching the analysis setting with rekordbox disconnected later**: a stored `rekordbox` setting with no rekordbox connected behaves as `booth`, so BPM never goes blank. Test in Task 9.

---

### Task 1: Validators in place

Nothing to build in the repo except a wrapper script; this makes every later "parse it with both parsers" step one command.

**Files:**
- Create: `scripts/cdj-validate.sh`

**Interfaces:**
- Produces: `scripts/cdj-validate.sh <stick-root>` exits 0 when rekordcrate and the Kaitai parser both parse every `export.pdb` and `USBANLZ/**/ANLZ*.{DAT,EXT}` under the root; prints the failing file and parser otherwise.

- [ ] **Step 1: Install rekordcrate**

Run: `cargo install rekordcrate --locked`
Expected: `rekordcrate --help` lists `dump-pdb`, `dump-anlz`, `list-playlists`.

- [ ] **Step 2: Compile crate-digger's Kaitai specs to Python, in a tools folder outside the repo**

```bash
mkdir -p ~/.booth-tools/crate-digger && cd ~/.booth-tools/crate-digger
curl -sSLO https://raw.githubusercontent.com/Deep-Symmetry/crate-digger/main/src/main/kaitai/rekordbox_anlz.ksy
curl -sSLO https://raw.githubusercontent.com/Deep-Symmetry/crate-digger/main/src/main/kaitai/rekordbox_pdb.ksy
kaitai-struct-compiler -t python rekordbox_anlz.ksy rekordbox_pdb.ksy
python3 -m venv venv && ./venv/bin/pip install kaitaistruct
```
Expected: `rekordbox_anlz.py` and `rekordbox_pdb.py` exist.

- [ ] **Step 3: Write the wrapper**

```bash
#!/bin/bash
# Parses a stick-shaped folder with rekordcrate and crate-digger's Kaitai spec.
#   scripts/cdj-validate.sh <stick-root>
set -uo pipefail
ROOT="$1"
KS=~/.booth-tools/crate-digger
fail=0
check_py() { # $1 module, $2 class, $3 file
  "$KS/venv/bin/python" -I -c "import sys; sys.path.insert(0, '$KS'); from $1 import $2; $2.from_file(sys.argv[1])" "$3" \
    || { echo "kaitai FAIL: $3"; fail=1; }
}
for pdb in "$ROOT"/PIONEER/rekordbox/export.pdb; do
  [ -f "$pdb" ] || continue
  rekordcrate dump-pdb "$pdb" > /dev/null || { echo "rekordcrate FAIL: $pdb"; fail=1; }
  check_py rekordbox_pdb RekordboxPdb "$pdb"
done
while IFS= read -r -d '' f; do
  rekordcrate dump-anlz "$f" > /dev/null || { echo "rekordcrate FAIL: $f"; fail=1; }
  check_py rekordbox_anlz RekordboxAnlz "$f"
done < <(find "$ROOT/PIONEER/USBANLZ" -type f \( -name '*.DAT' -o -name '*.EXT' \) -print0 2>/dev/null)
[ $fail = 0 ] && echo "all files parse"
exit $fail
```

- [ ] **Step 4: Prove it on known-good output**

Run: `chmod +x scripts/cdj-validate.sh && scripts/cdj-validate.sh ~/.booth/stick-exports/stereo-october-booth-grids`
Expected: `all files parse` (this is the spike's export that worked on the XDJ).

- [ ] **Step 5: Commit**

```bash
git add scripts/cdj-validate.sh
git commit -m "chore(cdj): one command to parse a stick folder with both parsers (P-BOO-5)"
```

---

### Task 2: Beat grids as stored numbers

Today `gridBeats` folds and phases from raw downbeats every call. Storage needs the folded grid plus bar phase, and the beat list rebuilt from them.

**Files:**
- Modify: `src/lib/server/analysis/grid.ts`
- Test: `scripts/verify-grid-stored.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface StoredGrid { periodMs: number; offsetMs: number; barPhase: number; shiftMs: number }
  export function storedGrid(fitted: Grid, downbeatsMs: number[], shiftMs: number): StoredGrid
  export function beatsFromStored(g: StoredGrid, durationMs: number): GridBeat[]
  export function storedBpm(g: StoredGrid): number   // rounded to 0.01, as written to the stick
  ```
  `gridBeats(fitted, downbeats, duration, shift)` keeps working and equals `beatsFromStored(storedGrid(fitted, downbeats, shift), duration)`.

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-grid-stored.ts
// A stored grid (folded period, offset, bar phase, time-base shift) must rebuild
// exactly the beats gridBeats produces from the tracker's raw output.
import { fitGrid, gridBeats, storedGrid, beatsFromStored, storedBpm } from '../src/lib/server/analysis/grid';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// 174 BPM tracker output (folds to 87), downbeats every 4th beat starting at beat 1.
const period = 60000 / 174;
const beats = Array.from({ length: 400 }, (_, k) => 123 + k * period + (k % 7 === 0 ? 4 : 0));
const downbeats = beats.filter((_, k) => k % 8 === 1);
const fitted = fitGrid(beats)!;
const direct = gridBeats(fitted, downbeats, 140_000, 19.6);
const g = storedGrid(fitted, downbeats, 19.6);
const rebuilt = beatsFromStored(g, 140_000);
assert(JSON.stringify(direct) === JSON.stringify(rebuilt), 'stored grid rebuilds the same beats');
assert(Math.abs(storedBpm(g) - 87) < 0.05, `folded tempo is 87 (got ${storedBpm(g)})`);
assert(g.barPhase >= 0 && g.barPhase < 4, 'bar phase is 0..3');
assert(rebuilt.every((b) => b.timeMs >= 0 && b.timeMs < 140_000), 'beats stay inside the track');
// Review focus: a 4-second interlude has too few beats to fit.
assert(fitGrid(beats.slice(0, 5)) === null, 'too few beats gives no grid');
assert(beatsFromStored(g, 0).length === 0, 'zero duration gives no beats');

if (failures) process.exit(1);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `bun scripts/verify-grid-stored.ts`
Expected: error, `storedGrid` is not exported.

- [ ] **Step 3: Implement**

In `grid.ts`, split `gridBeats`:

```ts
export interface StoredGrid {
	/** Folded into rekordbox's 70–180 BPM range. */
	periodMs: number;
	offsetMs: number;
	/** Which beat of four (mod 4, on the folded grid) starts a bar. */
	barPhase: number;
	/** Moves the grid onto rekordbox's time base for this file (rekordboxShiftMs). */
	shiftMs: number;
}

export function storedGrid(fitted: Grid, downbeatsMs: number[], shiftMs: number): StoredGrid {
	const grid = foldGrid(fitted, downbeatsMs);
	return { periodMs: grid.periodMs, offsetMs: grid.offsetMs, barPhase: barPhase(grid, downbeatsMs), shiftMs };
}

export function storedBpm(g: StoredGrid): number {
	return Math.round(6_000_000 / g.periodMs) / 100;
}

export function beatsFromStored(g: StoredGrid, durationMs: number): GridBeat[] {
	const tempoCenti = Math.round(6_000_000 / g.periodMs);
	const period = 6_000_000 / tempoCenti;
	// Pin the rounded tempo at mid-track, so rounding to 0.01 BPM drifts half as far at either end.
	const mid = Math.round((durationMs / 2 - g.offsetMs) / g.periodMs);
	const anchor = g.offsetMs + mid * g.periodMs + g.shiftMs;
	const out: GridBeat[] = [];
	for (let k = Math.ceil(-anchor / period); anchor + k * period < durationMs; k++) {
		const n = k + mid;
		out.push({ beatInBar: ((((n - g.barPhase) % 4) + 4) % 4) + 1, tempoCenti, timeMs: Math.round(anchor + k * period) });
	}
	return out;
}

export function gridBeats(fitted: Grid, downbeatsMs: number[], durationMs: number, shiftMs = 0): GridBeat[] {
	return beatsFromStored(storedGrid(fitted, downbeatsMs, shiftMs), durationMs);
}
```

Delete the old body of `gridBeats` (now the wrapper above).

- [ ] **Step 4: Run it**

Run: `bun scripts/verify-grid-stored.ts && bun check`
Expected: all `ok`, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/analysis/grid.ts scripts/verify-grid-stored.ts
git commit -m "refactor(analysis): beat grid as stored numbers, beats rebuilt from them (P-BOO-5)"
```

---

### Task 3: Waveforms from audio

**Files:**
- Create: `src/lib/server/analysis/waveform.ts`
- Test: `scripts/verify-waveform.ts`

**Interfaces:**
- Consumes: mono `Float32Array` at `BEAT_RATE` (22050), the same decode the beat tracker uses.
- Produces:
  ```ts
  export const WAVE_FPS = 150;          // half-frames per second, as players expect
  export interface Waveforms {
    preview: Uint8Array;     // PWAV body, 400 bytes: low 5 bits height, high 3 whiteness
    tiny: Uint8Array;        // PWV2 body, 100 bytes: low 4 bits height
    detail: Uint8Array;      // PWV3 body, one byte per half-frame, same encoding as preview
    colorPreview: Uint8Array;// PWV4 body, 1200 × 6 bytes
    colorDetail: Uint8Array; // PWV5 body, one big-endian u16 per half-frame: r3 g3 b3 h5 00
  }
  export interface WaveCalibration { heightGain: number; heightExp: number; whiteGain: number; colorGain: number; previewBytes: number[] }
  export const CALIBRATION: WaveCalibration
  export function waveforms(samples: Float32Array, rate: number, cal?: WaveCalibration): Waveforms
  export function encodeWaveforms(w: Waveforms): Uint8Array   // one file: 5 length-prefixed bodies
  export function decodeWaveforms(b: Uint8Array): Waveforms
  ```

The encodings come from crate-digger's analysis notes: PWAV/PWV3 bytes are `whiteness << 5 | height` (height 0–31, whiteness 0–7, whiter means more high-frequency content); PWV2 is height 0–15; PWV5 bits 15–13 red, 12–10 green, 9–7 blue, 6–2 height. PWV4's six bytes per column are only partly known (bytes 0–1 relate to whiteness; 2 energy in the bottom half of the spectrum, 3 bottom third, 4 middle, 5 top); Task 4 calibrates all scales against rekordbox's files, so the constants here are starting values.

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-waveform.ts
// Shape and encoding of Booth's waveforms on synthetic audio. How close they
// look to rekordbox's is Task 4's calibration, not this.
import { waveforms, encodeWaveforms, decodeWaveforms, WAVE_FPS } from '../src/lib/server/analysis/waveform';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const rate = 22050;
const tone = (hz: number, s: number, amp: number) =>
	Float32Array.from({ length: Math.round(rate * s) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
const concat = (...xs: Float32Array[]) => { const o = new Float32Array(xs.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of xs) { o.set(x, at); at += x.length; } return o; };

// 10 s: 5 s quiet bass, then 5 s loud treble.
const w = waveforms(concat(tone(60, 5, 0.1), tone(6000, 5, 0.9)), rate);
assert(w.preview.length === 400 && w.tiny.length === 100, 'preview 400 columns, tiny 100');
assert(w.detail.length === 10 * WAVE_FPS, 'detail is 150 entries a second');
assert(w.colorDetail.length === 2 * w.detail.length, 'colour detail is two bytes per entry');
assert(w.colorPreview.length === 1200 * 6, 'colour preview is 1200 columns of 6 bytes');
const h = (b: number) => b & 31, white = (b: number) => b >> 5;
assert(h(w.detail[1200]) > h(w.detail[300]), 'louder half is taller');
assert(white(w.detail[1200]) > white(w.detail[300]), 'treble half is whiter');
const blue = (i: number) => (((w.colorDetail[2 * i] << 8) | w.colorDetail[2 * i + 1]) >> 7) & 7;
const red = (i: number) => ((w.colorDetail[2 * i] << 8) | w.colorDetail[2 * i + 1]) >> 13;
assert(red(300) > blue(300) && blue(1200) > red(1200), 'bass reads red, treble reads blue');
assert(w.tiny.every((b) => b <= 15), 'tiny preview uses 4 bits');
// Review focus: silence and a 0.2 s blip don't crash and give flat, short output.
const silent = waveforms(new Float32Array(rate * 3), rate);
assert(silent.detail.every((b) => b === 0), 'silence is flat');
const blip = waveforms(tone(440, 0.2, 0.5), rate);
assert(blip.detail.length === 30 && blip.preview.length === 400, 'a 0.2 s file still gets a full preview');
const round = decodeWaveforms(encodeWaveforms(w));
assert(Buffer.compare(Buffer.from(round.colorDetail), Buffer.from(w.colorDetail)) === 0, 'encode/decode round-trips');

if (failures) process.exit(1);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `bun scripts/verify-waveform.ts`
Expected: module not found.

- [ ] **Step 3: Implement**

```ts
/**
 * Waveforms in the forms Pioneer players draw: the blue overview and scrolling
 * detail older players show, and the colour ones newer players show. Built from
 * the beat tracker's decode (mono, 22050 Hz), so a waveform costs one pass over
 * samples already in memory.
 *
 * Encodings from crate-digger's analysis notes. The scales (how tall, how white,
 * how saturated) are fitted to rekordbox's own files by
 * scripts/waveform-calibrate.ts; CALIBRATION holds the result.
 */
export const WAVE_FPS = 150;

export interface Waveforms { preview: Uint8Array; tiny: Uint8Array; detail: Uint8Array; colorPreview: Uint8Array; colorDetail: Uint8Array }
export interface WaveCalibration { heightGain: number; heightExp: number; whiteGain: number; colorGain: number; previewBytes: number[] }

// Starting values; Task 4 replaces them with fitted ones.
export const CALIBRATION: WaveCalibration = { heightGain: 31, heightExp: 0.5, whiteGain: 7, colorGain: 7, previewBytes: [127, 127, 127, 127, 127, 127] };

const onePole = (fc: number, rate: number) => 1 - Math.exp((-2 * Math.PI * fc) / rate);

/** Per half-frame RMS of the whole signal and of three bands (below 200 Hz, 200 Hz–2 kHz, above 2 kHz). */
function bands(samples: Float32Array, rate: number) {
	const hop = rate / WAVE_FPS;
	const n = Math.ceil(samples.length / hop);
	const all = new Float32Array(n), low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n);
	const a1 = onePole(200, rate), a2 = onePole(2000, rate);
	let l1 = 0, l2 = 0;
	const sums = [0, 0, 0, 0];
	let count = 0, frame = 0, next = hop;
	const flush = () => {
		const k = Math.max(count, 1);
		all[frame] = Math.sqrt(sums[0] / k); low[frame] = Math.sqrt(sums[1] / k); mid[frame] = Math.sqrt(sums[2] / k); high[frame] = Math.sqrt(sums[3] / k);
		sums.fill(0); count = 0; frame++;
	};
	for (let i = 0; i < samples.length; i++) {
		const x = samples[i];
		l1 += a1 * (x - l1);
		l2 += a2 * (x - l2);
		sums[0] += x * x; sums[1] += l1 * l1; sums[2] += (l2 - l1) ** 2; sums[3] += (x - l2) ** 2;
		count++;
		if (i + 1 >= next) { flush(); next += hop; }
	}
	if (count > 0 && frame < n) flush();
	return { all, low, mid, high, n };
}

const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, Math.round(v)));

export function waveforms(samples: Float32Array, rate: number, cal = CALIBRATION): Waveforms {
	const { all, low, mid, high, n } = bands(samples, rate);
	const height = Uint8Array.from(all, (v) => clamp(cal.heightGain * v ** cal.heightExp, 31));
	const white = Uint8Array.from({ length: n }, (_, i) => clamp((cal.whiteGain * high[i]) / (all[i] + 1e-9), 7));
	const detail = Uint8Array.from({ length: n }, (_, i) => (height[i] === 0 ? 0 : (white[i] << 5) | height[i]));
	const colorDetail = new Uint8Array(2 * n);
	for (let i = 0; i < n; i++) {
		const peak = Math.max(low[i], mid[i], high[i], 1e-9);
		const c = (v: number) => clamp((cal.colorGain * v) / peak, 7);
		const word = (c(low[i]) << 13) | (c(mid[i]) << 10) | (c(high[i]) << 7) | (height[i] << 2);
		colorDetail[2 * i] = word >> 8;
		colorDetail[2 * i + 1] = word & 0xff;
	}
	// Columns: tallest entry, average whiteness, across each slice of the track.
	const columns = (count: number, pick: (from: number, to: number) => number) =>
		Uint8Array.from({ length: count }, (_, c) => {
			const from = Math.floor((c * n) / count), to = Math.max(from + 1, Math.floor(((c + 1) * n) / count));
			return from < n ? pick(from, Math.min(to, n)) : 0;
		});
	const maxH = (f: number, t: number) => { let m = 0; for (let i = f; i < t; i++) m = Math.max(m, height[i]); return m; };
	const avgW = (f: number, t: number) => { let s = 0; for (let i = f; i < t; i++) s += white[i]; return Math.round(s / (t - f)); };
	const preview = columns(400, (f, t) => { const hh = maxH(f, t); return hh === 0 ? 0 : (avgW(f, t) << 5) | hh; });
	const tiny = columns(100, (f, t) => maxH(f, t) >> 1);
	const colorPreview = new Uint8Array(1200 * 6);
	const bandMax = (arr: Float32Array, f: number, t: number) => { let m = 0; for (let i = f; i < t; i++) m = Math.max(m, arr[i]); return m; };
	for (let c = 0; c < 1200; c++) {
		const f = Math.floor((c * n) / 1200), t = Math.min(n, Math.max(f + 1, Math.floor(((c + 1) * n) / 1200)));
		if (f >= n) break;
		const s = cal.previewBytes;
		const w = avgW(f, t) / 7;
		const row = [w * s[0], w * s[1], (bandMax(low, f, t) + bandMax(mid, f, t) / 2) * s[2], bandMax(low, f, t) * s[3], bandMax(mid, f, t) * s[4], bandMax(high, f, t) * s[5]];
		row.forEach((v, k) => (colorPreview[6 * c + k] = clamp(v, 255)));
	}
	return { preview, tiny, detail, colorPreview, colorDetail };
}

const ORDER = ['preview', 'tiny', 'detail', 'colorPreview', 'colorDetail'] as const;

export function encodeWaveforms(w: Waveforms): Uint8Array {
	const total = ORDER.reduce((s, k) => s + 4 + w[k].length, 0);
	const out = new Uint8Array(total);
	const v = new DataView(out.buffer);
	let at = 0;
	for (const k of ORDER) { v.setUint32(at, w[k].length); out.set(w[k], at + 4); at += 4 + w[k].length; }
	return out;
}

export function decodeWaveforms(b: Uint8Array): Waveforms {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const out = {} as Waveforms;
	let at = 0;
	for (const k of ORDER) { const len = v.getUint32(at); out[k] = b.slice(at + 4, at + 4 + len); at += 4 + len; }
	return out;
}
```

- [ ] **Step 4: Run it**

Run: `bun scripts/verify-waveform.ts && bun check`
Expected: all `ok`. If "bass reads red" fails, the 200 Hz one-pole is leaking; check band sums before changing the test.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/analysis/waveform.ts scripts/verify-waveform.ts
git commit -m "feat(analysis): waveforms in the forms Pioneer players draw (P-BOO-5)"
```

---

### Task 4: Calibrate waveforms and the MP3 seek index against rekordbox

rekordbox has analysed ~3,700 library files and its local store holds their `.DAT`/`.EXT`. This task fits Booth's waveform scales to them and works out the seek index (PVBR, 400 u32 entries after a 4-byte field; meaning undocumented).

**Files:**
- Create: `scripts/waveform-calibrate.ts`, `src/lib/server/cdj/vbr.ts`
- Modify: `src/lib/server/analysis/waveform.ts` (`CALIBRATION` values only)
- Test: `scripts/verify-vbr.ts`

**Interfaces:**
- Consumes: `indexLocalAnalysis`, `readSections` (`cdj/anlz.ts`); `mp3Frames` (`cdj/mp3.ts`); `waveforms` (Task 3); `decodeWhole`, `BEAT_RATE`; `rekordboxShiftMs`.
- Produces: `export function vbrIndex(path: string): Uint8Array | null` in `cdj/vbr.ts` — the PVBR body (1604 bytes: the 4-byte field then 400 big-endian u32), or null when Booth should write what rekordbox writes for non-MP3 files (the calibration reports what that is; see Step 5).

- [ ] **Step 1: Write the calibration script**

`scripts/waveform-calibrate.ts <db-copy> [--n 40] [--png out-dir]`:
1. Opens the DB copy read-only. Picks `n` file-backed tracks whose file name is in `indexLocalAnalysis()` (reuse the spike's rule: same name, and a beat grid whose last beat ends inside the track's duration; skip ambiguous names). Mix MP3 and M4A.
2. For each: `decodeWhole(path, BEAT_RATE)` → `waveforms(samples, BEAT_RATE)`; read rekordbox's PWAV, PWV2 (from `.DAT`), PWV3, PWV4, PWV5 (from `.EXT`) bodies via `readSections` (body starts at each section's `len_header`).
3. Aligns detail arrays by `round(rekordboxShiftMs(path) * 150 / 1000)` entries.
4. Reports per track and median: Pearson correlation and mean abs error of heights (PWV3 low 5 bits, PWAV, PWV2, PWV5 bits 6–2), whiteness (PWV3 high 3 bits), and each PWV5 colour channel; for PWV4, per-byte value range and correlation of each of rekordbox's six bytes with each of Booth's band envelopes.
5. Fits by least squares: `heightGain`/`heightExp` (grid search exp 0.3–1.0 step 0.05, gain fitted per exp, pick lowest error), `whiteGain`, `colorGain`, and a scale per PWV4 byte (`previewBytes`), mapping each rekordbox PWV4 byte to the Booth envelope it correlates with best. Prints the fitted `CALIBRATION` object as TypeScript.
6. With `--png`, writes per-track PPM images (rekordbox's PWV5 above Booth's, 3-bit channels scaled ×36) and converts them with `ffmpeg -i x.ppm x.png`.
7. For MP3s, also compares rekordbox's PVBR body with candidate formulas from `mp3Frames(path)` (N frames, offsets from the end of the ID3 tag, ID3 size A): (a) `offsets[floor(i*N/400)]`, (b) (a) + A, (c) `offsets[round(i*N/400)]` + A, (d) (a) with i from 1. Prints the fraction of exactly matching entries per formula, and the 4-byte leading field's values. For M4A files, prints what rekordbox's PVBR holds (all zeros, absent, or other).

- [ ] **Step 2: Run it on a DB copy**

```bash
S=/private/tmp/claude-501/-Users-luke-code-booth/5b25dcfe-0cdf-4f3e-9170-7a2f1bce22e8/scratchpad
sqlite3 ~/.booth/booth.db ".backup '$S/booth.db'"
bun scripts/waveform-calibrate.ts "$S/booth.db" --n 40 --png "$S/wave-png"
```
Expected: a report and a fitted calibration object. Acceptance after fitting: median height correlation ≥ 0.9 for PWV3 and PWAV, ≥ 0.85 for PWV5 height; whiteness correlation ≥ 0.6. If heights fall short, try peak instead of RMS in `bands` (add `peak` alongside RMS and let the fit pick) before changing anything else. Look at five PNGs side by side; colour should read as the same picture (bass red, hats blue/white), not identical numbers.

- [ ] **Step 3: Paste the fitted values into `CALIBRATION`**, rerun Step 2 to confirm the medians, rerun `bun scripts/verify-waveform.ts`.

- [ ] **Step 4: Write `verify-vbr.ts` (failing) from the winning formula**

```ts
// scripts/verify-vbr.ts
// Booth's MP3 seek index must equal rekordbox's for files rekordbox analysed.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { indexLocalAnalysis, readSections } from '../src/lib/server/cdj/anlz';
import { vbrIndex } from '../src/lib/server/cdj/vbr';

const files = process.argv.slice(2); // MP3 paths rekordbox has analysed (the calibration prints 10)
const local = indexLocalAnalysis();
let failures = 0;
for (const path of files) {
	const name = path.split('/').at(-1)!.normalize('NFC');
	const rb = local.get(name)?.[0];
	if (!rb) { console.error('no rekordbox analysis for', name); failures++; continue; }
	const pvbr = readSections(readFileSync(join(rb.dir, 'ANLZ0000.DAT'))).sections.find((s) => s.tag === 'PVBR')!;
	const theirs = pvbr.bytes.subarray(16);
	const ours = vbrIndex(path)!;
	const same = Buffer.compare(Buffer.from(ours), Buffer.from(theirs)) === 0;
	console.log(same ? 'ok:' : 'FAIL:', name);
	if (!same) failures++;
}
if (failures) process.exit(1);
```

Run it with the 10 paths: expected FAIL (module missing).

- [ ] **Step 5: Implement `cdj/vbr.ts` with the winning formula**

```ts
/**
 * The seek index rekordbox writes for MP3s (PVBR): 400 frame byte offsets at
 * evenly spaced points through the track, so a player can jump without
 * scanning a variable-bitrate file. Layout worked out against rekordbox's own
 * files by scripts/waveform-calibrate.ts; equal to rekordbox's on every file
 * checked (scripts/verify-vbr.ts).
 */
import { readFileSync } from 'node:fs';
import { mp3Frames } from './mp3';

export function vbrIndex(path: string): Uint8Array | null {
	const frames = mp3Frames(path);
	if (!frames) return null;
	const out = new Uint8Array(4 + 400 * 4);
	const v = new DataView(out.buffer);
	const n = frames.offsets.length;
	// Formula below = the calibration's winner; written here as candidate (a).
	for (let i = 0; i < 400; i++) v.setUint32(4 + 4 * i, frames.offsets[Math.floor((i * n) / 400)]);
	return out;
}
```

Replace the loop body and the leading 4-byte field with exactly what the calibration found (formula and field value). If no formula matched ≥ 95% of entries, stop here and report to Luke with the numbers; don't guess. For non-MP3 files, `vbrIndex` returns null and Task 5's builder writes what Step 1 found rekordbox writes for them.

- [ ] **Step 6: Run** `bun scripts/verify-vbr.ts <the 10 paths>` → all `ok`; `bun check`.

- [ ] **Step 7: Commit**

```bash
git add scripts/waveform-calibrate.ts scripts/verify-vbr.ts src/lib/server/cdj/vbr.ts src/lib/server/analysis/waveform.ts
git commit -m "feat(cdj): waveform scales and MP3 seek index fitted to rekordbox's files (P-BOO-5)"
```

---

### Task 5: Analysis files built from scratch, and the XDJ checkpoint

**Files:**
- Create: `src/lib/server/cdj/anlzBuild.ts`
- Modify: `src/lib/server/cdj/anlz.ts` (export the PQTZ section builder so `withBeatGrid` and the new builder share it)
- Modify: `scripts/spike-cdj-usb.ts` (add `--analysis booth`)
- Test: `scripts/verify-anlz-build.ts`

**Interfaces:**
- Consumes: `pathSection`, `readSections` (`anlz.ts`); `GridBeat`; `Waveforms`; `vbrIndex`.
- Produces:
  ```ts
  export interface TrackAnalysisFiles { dat: Uint8Array; ext: Uint8Array }
  export function buildAnalysisFiles(a: {
    usbPath: string; beats: GridBeat[]; waveforms: Waveforms; vbr: Uint8Array | null;
  }): TrackAnalysisFiles
  // in anlz.ts:
  export function beatGridSection(beats: BeatGrid['beats']): Uint8Array
  ```

Section order and header bytes copy a fresh rekordbox file (dumped 2026-11-24): file header 28 bytes, `PMAI`, then `00000001 00010000 00010000 00000000` after the length. `.DAT`: PPTH, PVBR (h=16), PQTZ (h=24, field `00080000`), PWAV (h=20, `00000190 00010000`), PWV2 (h=20, `00000064 00010000`), PCOB (h=24, `00000001 00000000 ffffffff`), PCOB (h=24, `00000000 00000000 ffffffff`). `.EXT`: PPTH, PWV3 (h=24, `00000001 <n> 00960000`), PCOB ×2 as above, PCO2 (h=20, `00000001 00000000`), PCO2 (h=20, `00000000 00000000`), PWV5 (h=24, `00000002 <n> 00960305`), PWV4 (h=24, `00000006 000004b0 00000000`). No PQT2 (players fall back to PQTZ; the spike drops it too). No `.2EX` (CDJ-3000 only, out of scope).

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-anlz-build.ts
// Booth-built analysis files have rekordbox's section layout and carry what
// they were given. Both external parsers are run by Step 4.
import { readSections, readBeatGrid, readPath } from '../src/lib/server/cdj/anlz';
import { buildAnalysisFiles } from '../src/lib/server/cdj/anlzBuild';
import { waveforms } from '../src/lib/server/analysis/waveform';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const rate = 22050;
const samples = Float32Array.from({ length: rate * 20 }, (_, i) => 0.5 * Math.sin(i / 3) * (i % 11025 < 2000 ? 1 : 0.1));
const w = waveforms(samples, rate);
const beats = Array.from({ length: 40 }, (_, k) => ({ beatInBar: (k % 4) + 1, tempoCenti: 12000, timeMs: 250 + k * 500 }));
const { dat, ext } = buildAnalysisFiles({ usbPath: '/Contents/A/B/x.mp3', beats, waveforms: w, vbr: null });

const tags = (f: Uint8Array) => readSections(f).sections.map((s) => s.tag).join(',');
assert(tags(dat) === 'PPTH,PVBR,PQTZ,PWAV,PWV2,PCOB,PCOB', `DAT layout (${tags(dat)})`);
assert(tags(ext) === 'PPTH,PWV3,PCOB,PCOB,PCO2,PCO2,PWV5,PWV4', `EXT layout (${tags(ext)})`);
const dv = new DataView(dat.buffer, dat.byteOffset);
assert(dv.getUint32(8) === dat.length, 'file length in header');
assert(readPath(readSections(dat).sections[0].bytes) === '/Contents/A/B/x.mp3', 'path round-trips');
assert(readBeatGrid(dat)!.beats.length === 40, 'beat grid round-trips');
const pwv3 = readSections(ext).sections.find((s) => s.tag === 'PWV3')!.bytes;
assert(pwv3.length === 24 + w.detail.length, 'PWV3 carries every detail entry');
// Review focus: a pulseless track has no beats; the grid section is empty, not missing.
const none = buildAnalysisFiles({ usbPath: '/Contents/x.mp3', beats: [], waveforms: w, vbr: null });
assert(readBeatGrid(none.dat)!.beats.length === 0, 'no beats gives an empty grid');
if (failures) process.exit(1);
```

- [ ] **Step 2: Run** → fails (module missing).

- [ ] **Step 3: Implement `anlzBuild.ts`**

Write a small `section(tag, headerFields: number[], body: Uint8Array, headerLen)` helper (fourcc, `len_header`, `len_tag`, then the u32 header fields, then the body), and assemble the two files in the order above with a 28-byte `PMAI` header. Move the PQTZ construction out of `withBeatGrid` into exported `beatGridSection(beats)` and use it in both. PVBR body: `vbr ?? <what Task 4 found rekordbox writes for non-MP3>` (1604 bytes). Section header field values exactly as listed above; `<n>` is the entry count.

- [ ] **Step 4: Run** `bun scripts/verify-anlz-build.ts && bun check` → all `ok`.

- [ ] **Step 5: `spike-cdj-usb.ts --analysis booth`**

Add the flag: for each track, decode once at `BEAT_RATE`, run the beat model (existing `boothGrid` logic, but keep the samples), `waveforms(samples)`, `vbrIndex(path)`, and `buildAnalysisFiles(...)` instead of copying rekordbox's files. Tracks rekordbox never analysed are no longer skipped in this mode. BPM in the database row comes from `storedBpm`. Keep `--grids booth` working as before.

- [ ] **Step 6: Write a scratch stick and parse it**

```bash
S=/private/tmp/claude-501/-Users-luke-code-booth/5b25dcfe-0cdf-4f3e-9170-7a2f1bce22e8/scratchpad
BOOTH_DB_PATH="$S/booth.db" bun scripts/spike-cdj-usb.ts --playlist "STEREO OCTOBER" --out "$S/stick-m1" --analysis booth
scripts/cdj-validate.sh "$S/stick-m1"
```
Expected: `all files parse`. Also run `rekordcrate dump-anlz` on one `.EXT` and eyeball that PWV3/PWV4/PWV5 decode with sensible values.

- [ ] **Step 7: Commit**

```bash
git add src/lib/server/cdj/anlzBuild.ts src/lib/server/cdj/anlz.ts scripts/spike-cdj-usb.ts scripts/verify-anlz-build.ts
git commit -m "feat(cdj): build a track's analysis files from scratch, no rekordbox (P-BOO-5)"
```

- [ ] **Step 8: STOP — XDJ checkpoint.** Report to Luke: the scratch folder path, what's in it, and the parser results. Ask for the go-ahead to copy it to a stick he chooses and load it on the XDJ-700 (he runs the copy, e.g. with `~/.booth/stick-exports/install-to-empty-stick.sh`). What to look for: overview and scrolling waveforms present and shaped like the music, grids on the beat, BPM right, seeking in an MP3 instant. Don't continue to Task 6 until Luke reports back; if the player shows its own partial analysis instead, the files were rejected — come back with that before changing anything.

---

### Task 6: The model reaches every Apple Silicon Mac

**Files:**
- Create: `src/lib/server/analysis/model.ts`
- Modify: `src/lib/server/env.ts` (add `BOOTH_MODELS_PATH`, `BOOTH_MODEL_URL`)
- Test: `scripts/verify-model.ts`

**Interfaces:**
- Produces:
  ```ts
  export const MODEL_SHA256: string            // of ~/.booth/models/beat_this-final0.onnx
  export const MODEL_URL: string               // https://github.com/lukenewman/booth/releases/download/models-v1/beat_this-final0.onnx
  export function modelPath(): string          // BOOTH_MODELS_PATH ?? ~/.booth/models, + file name
  export function gridsSupported(): boolean    // process.arch === 'arm64' && onnxruntime-node resolvable
  export async function ensureModel(onProgress?: (bytes: number, total: number) => void): Promise<string>
  ```
  `ensureModel` returns the path when the file exists with the right hash; otherwise downloads to `<path>.part`, checks the hash, renames; throws `ModelUnavailableError` (with a reason) on network or hash failure. Never leaves a bad file at the final path.

- [ ] **Step 1: Compute the hash** — `shasum -a 256 ~/.booth/models/beat_this-final0.onnx`; put it in `MODEL_SHA256`.

- [ ] **Step 2: Write the failing test** — serves a fake model from a local `Bun.serve` on port 5198 and checks: a download with the right hash lands and returns the path; a second call doesn't download; a server returning wrong bytes throws and leaves no file at the final path; a 404 throws. Use `BOOTH_MODELS_PATH` in scratch and `BOOTH_MODEL_URL` pointing at the local server, and pass the fake file's hash through an exported `ensureModelFrom(url, sha, dir)` that `ensureModel` wraps (so the test needn't fake the real hash).

```ts
// scripts/verify-model.ts
import { mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { ensureModelFrom } from '../src/lib/server/analysis/model';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const body = new Uint8Array(200_000).map((_, i) => i % 251);
const sha = createHash('sha256').update(body).digest('hex');
let hits = 0;
const server = Bun.serve({ port: 5198, fetch(req) {
	hits++;
	const p = new URL(req.url).pathname;
	if (p === '/good') return new Response(body);
	if (p === '/bad') return new Response(body.slice(1));
	return new Response('no', { status: 404 });
} });
const dir = mkdtempSync(join(tmpdir(), 'booth-model-'));
const got = await ensureModelFrom('http://localhost:5198/good', sha, dir);
assert(existsSync(got), 'downloaded and checked');
await ensureModelFrom('http://localhost:5198/good', sha, dir);
assert(hits === 1, 'second call does not download');
const dir2 = mkdtempSync(join(tmpdir(), 'booth-model-'));
let threw = false;
try { await ensureModelFrom('http://localhost:5198/bad', sha, dir2); } catch { threw = true; }
assert(threw && readdirSync(dir2).length === 0, 'wrong bytes throw and leave nothing');
threw = false;
try { await ensureModelFrom('http://localhost:5198/missing', sha, dir2); } catch { threw = true; }
assert(threw, '404 throws');
server.stop();
if (failures) process.exit(1);
```

- [ ] **Step 3: Implement `model.ts`** (`fetch` streaming to `<file>.part` with a hash computed as it streams, rename on match, delete `.part` on any failure; `gridsSupported` tries `import.meta.resolve('onnxruntime-node')` inside try/catch and checks `process.arch`).

- [ ] **Step 4: Run** `bun scripts/verify-model.ts && bun check` → all `ok`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/analysis/model.ts src/lib/server/env.ts scripts/verify-model.ts
git commit -m "feat(analysis): download the beat model once, checked, on first analysis (P-BOO-5)"
```

- [ ] **Step 6: Ask Luke** to create the `models-v1` release and upload the model (outward-facing; his step). Give him the command: `gh release create models-v1 ~/.booth/models/beat_this-final0.onnx --title "Analysis model" --notes "beat_this final0 (MIT), exported to ONNX for Booth's beat grids."` Continue with Task 7 meanwhile; the real URL is only exercised in Task 11.

---

### Task 7: Storage, one-file analysis, and the worker process

**Files:**
- Create: `src/lib/server/db/migrations/031_file_analysis.sql`
- Create: `src/lib/server/analysis/analyzeFile.ts`, `src/lib/server/analysis/worker.ts`, `src/lib/server/analysis/store.ts`
- Modify: `src/lib/server/env.ts` (`BOOTH_ANALYSIS_PATH`, default `~/.booth/analysis`)
- Modify: `package.json` (`build` also bundles the worker)
- Test: `scripts/verify-analysis-store.ts`

**Interfaces:**
- Produces:
  ```sql
  CREATE TABLE file_analysis (
    file_id      TEXT PRIMARY KEY REFERENCES audio_file(id) ON DELETE CASCADE,
    version      INTEGER NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('ok', 'no_pulse', 'no_grid', 'failed')),
    file_size    INTEGER, file_mtime_ms INTEGER,   -- what was analysed; a change re-queues
    duration_ms  INTEGER,
    bpm          REAL,                             -- storedBpm, null unless status 'ok'
    grid_period_ms REAL, grid_offset_ms REAL, grid_bar_phase INTEGER, grid_shift_ms REAL,
    has_waveform INTEGER NOT NULL DEFAULT 0,
    error        TEXT,
    attempts     INTEGER NOT NULL DEFAULT 0,       -- worker deaths on this file
    analysed_at  TEXT NOT NULL
  );
  ```
  `status`: `ok` grid and BPM; `no_pulse` tracker found no steady beat (waveform only); `no_grid` this machine can't run the tracker (Intel; waveform only, re-queued if a later machine can); `failed` decode error.
  ```ts
  // analyzeFile.ts — pure apart from reading the file; no DB.
  export const ANALYSIS_VERSION = 1;
  export interface FileAnalysis {
    status: 'ok' | 'no_pulse' | 'no_grid'; durationMs: number;
    grid: StoredGrid | null; bpm: number | null; waveforms: Waveforms;
  }
  export async function analyzeFile(path: string, model: BeatModel | null): Promise<FileAnalysis>
  // store.ts
  export function waveformPath(fileId: string): string               // <BOOTH_ANALYSIS_PATH>/<fileId>.wave
  export function saveAnalysis(db: Database, fileId: string, file: { size: number; mtimeMs: number }, a: FileAnalysis | { failed: string }, tmpWave?: string): void
  export function loadAnalysis(db: Database, fileId: string): (StoredAnalysisRow & { waveforms: Waveforms | null }) | null
  // worker.ts — stdin: one JSON line per job {fileId, path, wavePath}; stdout: one JSON line per result
  //   {fileId, ok: true, analysis: Omit<FileAnalysis,'waveforms'>} after writing waveforms to `${wavePath}.tmp`
  //   {fileId, ok: false, error}
  ```
  Duration comes from the decoded sample count. A grid whose `fitGrid` returns null, or whose inliers are under 0.5, is `no_pulse`.

- [ ] **Step 1: Write the failing test** (`verify-analysis-store.ts`): in-memory DB with `runMigrations`; insert an `audio_file` row; `saveAnalysis` with a fake `FileAnalysis` and a temp waveform file → row present, waveform renamed to `waveformPath`, `loadAnalysis` returns the same grid and waveforms; save a `{failed}` result → status `failed`, no waveform; delete the `audio_file` row → analysis row gone (cascade); a save whose temp wave file is missing stores `has_waveform = 0` rather than throwing. Use `BOOTH_ANALYSIS_PATH` in a mkdtemp folder.

- [ ] **Step 2: Run** → fails.

- [ ] **Step 3: Implement** the migration, `store.ts` (rename temp → final inside the same call as the row upsert, row written in a transaction after the rename succeeds), `analyzeFile.ts` (one `decodeWhole(path, BEAT_RATE)`; if `model`, `pickBeats(await trackLogits(logMelSpectrogram(samples), model))` → `fitGrid` → `storedGrid(fitted, downbeats, rekordboxShiftMs(path))`; `waveforms(samples, BEAT_RATE)`), and `worker.ts`:

```ts
/**
 * Analysis worker: its own process, because an onnxruntime session holds about
 * 1.6 GB it never gives back and Bun crashes tearing onnxruntime down. Reads
 * jobs from stdin, writes results to stdout, never touches the database (the
 * server is the only writer). Ends with process.exit() for the teardown reason.
 */
import { analyzeFile } from './analyzeFile';
import { encodeWaveforms } from './waveform';
import { gridsSupported, modelPath } from './model';

const model = gridsSupported() && !process.env.BOOTH_ANALYSIS_NO_GRID ? await (await import('./beats')).onnxBeatModel(modelPath()) : null;
const lines = console; // Bun: `for await (const line of console)` reads stdin lines
for await (const line of lines) {
	if (!line.trim()) continue;
	const { fileId, path, wavePath } = JSON.parse(line);
	try {
		const a = await analyzeFile(path, model);
		await Bun.write(`${wavePath}.tmp`, encodeWaveforms(a.waveforms));
		const { waveforms: _, ...rest } = a;
		process.stdout.write(JSON.stringify({ fileId, ok: true, analysis: rest }) + '\n');
	} catch (e) {
		process.stdout.write(JSON.stringify({ fileId, ok: false, error: String((e as Error).message ?? e) }) + '\n');
	}
}
process.exit(0);
```

`package.json` build: `"build": "bunx --bun vite build && bun build src/lib/server/analysis/worker.ts --target bun --outfile build/analysis-worker.js --external onnxruntime-node"`. The server finds the worker at `build/analysis-worker.js` next to its own build output in production, and runs `src/lib/server/analysis/worker.ts` under `bun dev` (resolve with `existsSync` on both, preferring the built one when `import.meta.env.PROD`).

- [ ] **Step 4: Run** `bun scripts/verify-analysis-store.ts && bun check` → all `ok`. Then a real-file smoke test of the worker against one library MP3 (read-only):

```bash
echo '{"fileId":"x","path":"<an mp3 path>","wavePath":"'$S'/x.wave"}' | bun src/lib/server/analysis/worker.ts
```
Expected: one JSON line with `status: "ok"` and a BPM; `$S/x.wave.tmp` exists.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/db/migrations/031_file_analysis.sql src/lib/server/analysis/{analyzeFile,worker,store}.ts src/lib/server/env.ts package.json scripts/verify-analysis-store.ts
git commit -m "feat(analysis): per-file analysis store and an out-of-process worker (P-BOO-5)"
```

---

### Task 8: The background queue

**Files:**
- Create: `src/lib/server/analysis/queue.ts`
- Modify: `src/lib/server/library/sync_run.ts` (kick the queue after each sync, beside the existing tempo pass, which stays as the fallback estimate)
- Modify: `src/hooks.server.ts` (start the queue on boot unless `BOOTH_NO_ANALYSIS=1`)
- Test: `scripts/verify-analysis-queue.ts`

**Interfaces:**
- Consumes: `saveAnalysis`, `waveformPath`, `ANALYSIS_VERSION`, `ensureModel`, `gridsSupported`.
- Produces:
  ```ts
  export interface QueueStatus {
    total: number; done: number; running: number; mode: 'normal' | 'fast';
    onBattery: boolean; batteryOverride: boolean; gridsSupported: boolean;
    model: 'ready' | 'downloading' | 'unavailable'; modelError?: string; paused: boolean;
  }
  export function pendingFiles(db: Database, opts?: { priority?: string[] }): { fileId: string; path: string }[]
  export function setPriorityProvider(fn: (db: Database) => string[]): void  // milestone 2 passes stick files
  export function startAnalysisQueue(db: Database, spawnWorker?: WorkerSpawner): void   // idempotent
  export function kickAnalysisQueue(): void
  export function setQueueMode(mode: 'normal' | 'fast', batteryOverride: boolean): void
  export function analysisStatus(): QueueStatus
  export type WorkerSpawner = () => { send(job: object): void; onResult(cb: (r: any) => void): void; onExit(cb: (code: number) => void): void; kill(): void }
  ```
  **Pending** = `audio_file` rows with `present = 1` and the file existing on disk, with no `file_analysis` row, or a row whose `version < ANALYSIS_VERSION`, or whose `file_size`/`file_mtime_ms` differ from the file's current ones, or whose status is `no_grid` while `gridsSupported()`; excluding rows with `attempts >= 2` whose file is unchanged. Priority ids first, then newest `first_seen_at` first.
  **Workers:** normal = 1; fast = `max(1, min(os.availableParallelism() - 2, floor((os.totalmem()/2**30 - 4) / 2)))`; on battery (`pmset -g batt` contains `'Battery Power'`, checked each minute) = 1 unless `batteryOverride`. Spawned with `nice -n 10`.
  **A worker exit while holding a job** increments that file's `attempts` (upsert a `failed` row with the error "analysis worker stopped") and spawns a replacement.

- [ ] **Step 1: Write the failing test** with a fake `WorkerSpawner` (in-process; results via `queueMicrotask`) over an in-memory DB and temp files:
  - three present files → all three analysed, `done === total === 3`;
  - a file deleted before its turn → no row, not counted as failed, pending again once recreated;
  - a file whose mtime changes after analysis → pending again;
  - a fake worker that exits mid-job → that file has `attempts = 1`, a new worker is spawned, the others finish; after a second death on the same unchanged file it isn't pending;
  - priority ids come first;
  - `setQueueMode('fast', false)` with a stubbed battery check returning true → still one worker; with override → more than one (stub `os` values through an exported `__setEnvironmentForTests({ cores, memGb, onBattery })`);
  - restart: a `.wave.tmp` left behind with no row → ignored and the file re-analysed (Review focus).

- [ ] **Step 2: Run** → fails.

- [ ] **Step 3: Implement `queue.ts`.** Real spawner: `Bun.spawn(['nice', '-n', '10', process.execPath, workerFile()], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })`, lines parsed from stdout. On first start with `gridsSupported()`, call `ensureModel` (status `downloading`, then `ready`; on failure `unavailable` with the reason, and run waveform-only jobs: workers get `BOOTH_ANALYSIS_NO_GRID=1` and analyses come back `no_grid`). Each result calls `saveAnalysis(db, fileId, statOf(path), result, waveformPath(fileId) + '.tmp')`. Wire `kickAnalysisQueue()` into `sync_run.ts` right after the existing `startBackgroundAnalysis` block, and `startAnalysisQueue(db)` in `hooks.server.ts` init beside the other boot work.

- [ ] **Step 4: Run** `bun scripts/verify-analysis-queue.ts && bun check` → all `ok`.

- [ ] **Step 5: Throwaway-server smoke test** on a DB copy with a small folder source:

```bash
S=/private/tmp/claude-501/-Users-luke-code-booth/5b25dcfe-0cdf-4f3e-9170-7a2f1bce22e8/scratchpad
mkdir -p "$S/srv"/{backups,recordings,analysis}
BOOTH_DB_PATH="$S/booth.db" BOOTH_SETTINGS_PATH="$S/srv/settings.env" BOOTH_BACKUP_PATH="$S/srv/backups" \
BOOTH_RECORDINGS_PATH="$S/srv/recordings" BOOTH_ANALYSIS_PATH="$S/srv/analysis" BOOTH_NO_SYNC=1 \
PORT=5197 bunx --bun vite dev --port 5197 --strictPort > "$S/srv/log" 2>&1 &
echo $! > "$S/srv/pid"
```
After a minute, `sqlite3 "$S/booth.db" "select status, count(*) from file_analysis group by 1"` shows rows growing, one worker in `ps`. Then `kill $(cat "$S/srv/pid")` and its worker children (`pkill -P <pid>` only for that PID).

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/analysis/queue.ts src/lib/server/library/sync_run.ts src/hooks.server.ts scripts/verify-analysis-queue.ts
git commit -m "feat(analysis): background queue over the library, normal and fast modes (P-BOO-5)"
```

---

### Task 9: Booth's tempo outranks rekordbox's, by setting (BOO-116)

**Files:**
- Modify: `src/lib/bpm.ts` (`BpmProvider` adds `'booth'`)
- Modify: `src/lib/server/library/bpm.ts`
- Modify: `src/lib/components/PlayerBar.svelte` (tooltip text for `booth`: "from Booth's analysis"; existing `analysis` becomes "estimated")
- Test: `scripts/verify-bpm-precedence.ts`

**Interfaces:**
- Produces:
  ```ts
  export type AnalysisSource = 'booth' | 'rekordbox';
  export function analysisSource(): AnalysisSource   // BOOTH_ANALYSIS_SOURCE, but 'booth' when rekordbox isn't connected (REKORDBOX_XML_PATH unset)
  export function resolveBpm(facets: FacetLike[], source?: AnalysisSource): ResolvedBpm | null
  ```
  Booth's analysed BPM enters `resolveBpmForTracks` as a facet-like row `{ source: 'booth-analysis', key: 'bpm' }`, joined `track → source_link (source 'local') → audio_file → file_analysis` where `status = 'ok'`. Precedence:
  - `booth`: booth-analysis, rekordbox, old estimate (`local/bpmAnalyzed`), tag, tapped.
  - `rekordbox`: rekordbox, booth-analysis, old estimate, tag, tapped.

- [ ] **Step 1: Write the failing test**: facet sets with all providers present → `booth` wins under `booth`, `rekordbox` under `rekordbox`; only old estimate + tag → old estimate; `analysisSource()` returns `booth` when the setting says `rekordbox` but `REKORDBOX_XML_PATH` is unset (Review focus); a DB fixture (in-memory, migrations, one local track with an `audio_file` and a `file_analysis` row at 124.5) → `resolveBpmForTracks` returns 124.5 provider `booth`.

- [ ] **Step 2: Run** → fails. Also run the existing `bun scripts/verify-bpm.ts` now, and note its result to compare after.

- [ ] **Step 3: Implement**: precedence becomes a function of the source; update the long comment above it (rekordbox was first because DJs hand-correct it; Booth's tracker now beats it on the listening test and on the XDJ, and the setting keeps rekordbox's for those who corrected theirs; BOO-116).

- [ ] **Step 4: Run** both verify scripts and `bun check`. `verify-bpm.ts` must still pass; if one of its cases asserts rekordbox-first by default, update that case to set `BOOTH_ANALYSIS_SOURCE=rekordbox` and say so in the commit message.

- [ ] **Step 5: Commit**

```bash
git add src/lib/bpm.ts src/lib/server/library/bpm.ts src/lib/components/PlayerBar.svelte scripts/verify-bpm-precedence.ts scripts/verify-bpm.ts
git commit -m "feat(bpm): Booth's analysed tempo outranks rekordbox's unless you choose rekordbox (BOO-116)"
```

---

### Task 10: Analysis panel

**Files:**
- Create: `src/routes/api/analysis/+server.ts`, `src/lib/components/AnalysisPanel.svelte`
- Modify: `src/lib/components/SyncRunHistory.svelte` (mount after `<RekordboxPanel …/>`)
- Test: CDP before/after snapshot (see memory: CDP harness) on a throwaway server

**Interfaces:**
- Consumes: `analysisStatus`, `setQueueMode`, `analysisSource`, `writeSetting`.
- Produces: `GET /api/analysis` → `QueueStatus & { source: AnalysisSource; rekordboxConnected: boolean }`; `POST /api/analysis` body `{ mode?: 'normal'|'fast', batteryOverride?: boolean, source?: AnalysisSource }` → same shape. Mode and override persist in the settings file (`BOOTH_ANALYSIS_MODE`, `BOOTH_ANALYSIS_BATTERY_OVERRIDE`) and are applied on boot.

Panel content (match RekordboxPanel's markup and classes):
- Heading "Analysis". Line: "Analysed 1,204 of 4,400 tracks" (or "All 4,400 tracks analysed"); "Downloading the analysis model… 34 MB of 79 MB" while downloading; the reason when unavailable.
- Fast mode switch with the warning beneath: "Uses several CPU cores at once: the fans will run, the laptop gets hot, and the battery drains fast. On battery it stays at one core unless you allow it." plus a "Allow on battery" checkbox, shown only when fast is on.
- When `!gridsSupported`: "Beat grids need an Apple Silicon Mac. This Mac gets waveforms only."
- When `rekordboxConnected`: radio "Use Booth's analysis (recommended)" / "Use rekordbox's where it has analysed a track". Help text: "Decides the BPM Booth shows and what goes on your sticks. Booth keeps analysing either way."
- Polls `GET` every 5 s while not all done.

- [ ] **Step 1: Implement the route and panel.**
- [ ] **Step 2: Verify** on the throwaway server from Task 8 Step 5: `curl -s localhost:5197/api/analysis | jq` shows the status; POST `{mode:"fast"}` then GET shows `mode: "fast"`; CDP screenshot of Sources → Local shows the panel with both states (rekordbox connected in the DB copy's settings vs. not). `bun check`.
- [ ] **Step 3: Commit**

```bash
git add src/routes/api/analysis/+server.ts src/lib/components/AnalysisPanel.svelte src/lib/components/SyncRunHistory.svelte
git commit -m "feat(ui): Analysis panel: progress, fast mode, Booth or rekordbox (P-BOO-5)"
```

---

### Task 11: Packaging and the end-to-end check in the app

**Files:**
- Modify: `desktop/build.sh` (after `bun install --production`: delete `node_modules/onnxruntime-node/bin/napi-v*/{linux,win32}`; copy nothing else, the worker is in `build/`)
- Modify: `packaging/build-mac.sh` (for `x64`: `rm -rf "$STAGE/app/node_modules/onnxruntime-node"` before the native-module check, with a comment that Intel gets waveforms only)
- Modify: `docs/CONTEXT.md` ("Tempo analysis", "Beat grids", "CDJ USB export": what's now in the app, the stored-analysis model, worker reasoning, model download, Intel limits, calibration and PVBR findings)

- [ ] **Step 1: Intel zip builds again** — `packaging/build-mac.sh x64` passes the native-module check. (Don't publish anything.)
- [ ] **Step 2: Dev desktop build** — `desktop/build.sh dev`; per memory the dev app uses `~/.booth-local` on :4747, so it never touches `~/.booth`. Launch it; confirm in its log that the model downloads from the real release (Task 6 Step 6 must be done; if not, ask Luke) and a worker starts, then rows appear in `~/.booth-local/booth.db`'s `file_analysis`. Check the bundle size didn't grow by more than ~40 MB over the previous dev build (`du -sh`).
- [ ] **Step 3: Update CONTEXT.md**, commit:

```bash
git add desktop/build.sh packaging/build-mac.sh docs/CONTEXT.md
git commit -m "build: ship the analysis worker; Intel zip without the beat tracker (P-BOO-5)"
```

- [ ] **Step 4: Close the loop in Linear** — comment on BOO-116 that Booth's tempo now outranks rekordbox's by default with a library-wide setting, per-track choice is BOO-146; move it to Done. Report to Luke: what shipped, calibration numbers, the XDJ result from Task 5, anything left uncertain.
