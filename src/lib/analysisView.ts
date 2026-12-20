// What the Analysis popover says in each state. Pure, pinned by scripts/verify-status-icons.ts.
import { analysisSpan, analysisSpanFor } from './hub';
import { analysisGoing, type AnalysisStatus } from './statusIcons';

export interface AnalysisView {
  /** What analysis is, until something has been analyzed; 'full' also says how to start it. */
  intro: 'full' | 'short' | null;
  status: { text: string; small: string | null; progress?: { value: number; max: number } } | null;
  /** Whether the switches show at all. */
  switches: boolean;
  /** The small line under "Analyze automatically". */
  auto: string;
  faster: { small: string; disabled: boolean };
  /** Whether "On battery too" shows, under "Analyze faster". */
  battery: boolean;
}

const CPU = 'Uses much more CPU: fans spin up, the battery drains faster, and your Mac may slow down.';
const PREPARING = 'Booth downloads what it needs for beat grids once. Analysis starts when that’s done.';

const STALLED = 'Booth couldn’t start analyzing. Your Mac may be low on memory: try closing other apps. Booth tries again after the next sync.';

const n = (x: number) => x.toLocaleString();
const files = (x: number) => `${n(x)} ${x === 1 ? 'file' : 'files'}`;
const mb = (bytes: number) => Math.round(bytes / 1e6);

/** Where the time left is measured from. `seen` is the latest look; `speed` is what the rate depends on. */
export interface EtaStart { at: number; done: number; seen: number; speed: string }

/** Polls come every 5 s, or every minute in a page left in the background. Longer, and the Mac slept. */
const SLEPT_MS = 3 * 60_000;

/** The start to measure from after this look: a new one when the run, its speed or the Mac's sleep broke the old one. */
export function etaStart(prev: EtaStart | null, s: AnalysisStatus, now: number): EtaStart | null {
  if (!analysisGoing(s)) return null;
  const speed = s.mode === 'fast' ? `fast ${s.fastWorkers}` : 'normal';
  if (prev && s.done >= prev.done && prev.speed === speed && now - prev.seen < SLEPT_MS) return { ...prev, seen: now };
  return { at: now, done: s.done, seen: now, speed };
}

/** How long `ahead` files take with "Analyze faster" on. Held back by the battery, it's the plugged-in time, and says so. Null when faster changes nothing. */
export function fasterEstimate(s: Pick<AnalysisStatus, 'fastWorkers' | 'maxWorkers' | 'onBattery' | 'batteryOverride'>, ahead: number): string | null {
  const heldBack = s.onBattery && !s.batteryOverride;
  const workers = heldBack ? s.maxWorkers : s.fastWorkers;
  if (ahead <= 0 || workers <= 1) return null;
  return `Estimated ${analysisSpanFor(ahead, workers)}${heldBack ? ' when plugged in' : ''}.`;
}

/** `eta` is the minutes left as measured on the page, null until there's enough to go on. */
export function analysisView(s: AnalysisStatus, eta: number | null): AnalysisView {
  const going = analysisGoing(s);
  // Files still to analyze: failed ones are left out, the popover lists them apart (BOO-265).
  const left = Math.max(0, s.library - s.analysed - s.failed);
  const heldBack = s.onBattery && !s.batteryOverride;
  const tooSmall = s.maxWorkers <= 1;
  const fast = s.mode === 'fast';

  const status = statusLine(s, eta, going, left);
  const intro = s.analysed > 0 ? null : status ? 'short' : 'full';

  let auto: string;
  if (s.scope === 'library') auto = 'New files are analyzed after each sync.';
  else if (left === 0) auto = 'Analyzes new files after each sync.';
  else if (fast && s.fastWorkers > 1) auto = `${files(left)}. Estimated ${analysisSpanFor(left, s.fastWorkers)} with “Analyze faster” on.`;
  else auto = `${files(left)}. Estimated ${analysisSpanFor(left)}. Runs on limited CPU.`;

  const ahead = going ? s.total - s.done : left;
  const estimate = fasterEstimate(s, ahead);
  let faster: string;
  if (tooSmall) faster = 'This Mac can only analyze one file at a time.';
  else if (fast && heldBack) faster = `On battery now, so Booth ${going ? 'is going' : 'will go'} at normal speed.${estimate ? ` ${estimate}` : ''}`;
  else faster = `${!fast && estimate ? `${estimate} ` : ''}${CPU}`;

  return {
    intro,
    status,
    switches: s.library > 0 && s.ffmpeg,
    auto,
    faster: { small: faster, disabled: tooSmall && !fast },
    battery: fast && !tooSmall,
  };
}

function statusLine(s: AnalysisStatus, eta: number | null, going: boolean, left: number): AnalysisView['status'] {
  if (!s.ffmpeg) return null; // Its own row says so.
  if (s.library === 0) return { text: 'Nothing to analyze yet', small: null };
  if (going) {
    return {
      text: `Analyzing ${n(s.done)} of ${files(s.total)}`,
      small: `${eta === null ? '' : `About ${analysisSpan(eta)} left. `}Keep Booth open.`,
      progress: { value: s.done, max: s.total },
    };
  }
  if (s.model === 'downloading' && s.modelProgress?.total) {
    return { text: `Getting ready: ${mb(s.modelProgress.bytes)} of ${mb(s.modelProgress.total)} MB`, small: PREPARING };
  }
  if (s.stalled) return { text: `${n(s.analysed)} of ${files(s.library)} analyzed`, small: STALLED };
  if (left === 0) {
    if (s.failed) return { text: `${n(s.analysed)} of ${files(s.library)} analyzed`, small: null };
    return { text: s.library === 1 ? 'The 1 file in your library is analyzed' : `All ${files(s.library)} analyzed`, small: null };
  }
  const text = `${n(s.analysed)} of ${files(s.library)} analyzed`;
  if (s.scope === 'library') {
    // Not stalled, and nothing running with files left, means Booth couldn't open them: the queue skips those until a sync looks again.
    return { text, small: s.model === 'downloading' ? 'Getting ready…' : 'Booth can’t get to the rest right now. If they’re on a drive, plug it in and sync.' };
  }
  if (s.analysed === 0) return null; // The introduction says what to do.
  return { text, small: 'Analyze playlists, releases and tracks from their pages. Tracks synced to a stick are always analyzed.' };
}
