// What the title bar's two status icons show, and what a screen reader hears. Pure, pinned by scripts/verify-status-icons.ts.
import { attentionTotal, type AttentionRow } from './hub';

/** GET /api/analysis. `total` and `done` are the current run's; `analysed`, `library` and `failed` are the library's. */
export interface AnalysisStatus {
  total: number;
  done: number;
  running: number;
  mode: 'normal' | 'fast';
  /** How many files at once faster would do right now: 1 on battery unless allowed. */
  fastWorkers: number;
  /** The same, plugged in: 1 means this Mac can't go faster. */
  maxWorkers: number;
  scope: 'requested' | 'library';
  onBattery: boolean;
  batteryOverride: boolean;
  gridsSupported: boolean;
  model: 'ready' | 'downloading' | 'unavailable';
  modelProgress?: { bytes: number; total: number };
  modelError?: string | null;
  analysed: number;
  library: number;
  failed: number;
  ffmpeg: boolean;
  /** Files are waiting, but analysis couldn't start: it tries again at the next sync (BOO-320). */
  stalled: boolean;
}

export interface IconView {
  tone: 'dim' | 'running' | 'needs';
  /** Beside the icon: a percent, a count, or the word "Analyze" until something has been. */
  text: string | null;
  /** A small "!" on the icon: files failed, or analysis can't run. */
  mark: boolean;
  spoken: string;
}

const n = (x: number) => x.toLocaleString();

/** Analysis is running, with files left in this run. */
export const analysisGoing = (s: AnalysisStatus | null): boolean => !!s && s.running > 0 && s.done < s.total;

export function analysisIcon(s: AnalysisStatus | null): IconView {
  if (!s) return { tone: 'dim', text: null, mark: false, spoken: 'Analysis' };
  // Missing beat grids (an Intel Mac, a model that didn't download) are the popover's to explain: analysis still runs.
  if (!s.ffmpeg) return { tone: 'needs', text: null, mark: true, spoken: 'Analysis can’t run' };
  const mark = s.failed > 0;
  const failed = `${n(s.failed)} ${s.failed === 1 ? 'file' : 'files'} couldn’t be analyzed`;
  if (analysisGoing(s)) {
    const percent = `${Math.min(99, Math.floor((s.done / s.total) * 100))}%`;
    return { tone: 'running', text: percent, mark, spoken: `Analysis: ${percent} done${mark ? `, ${failed}` : ''}` };
  }
  if (s.stalled) return { tone: 'needs', text: null, mark: true, spoken: `Analysis stopped${mark ? `, ${failed}` : ''}` };
  if (mark) return { tone: 'needs', text: null, mark, spoken: `Analysis: ${failed}` };
  if (s.analysed === 0) return { tone: 'dim', text: 'Analyze', mark, spoken: s.library === 0 ? 'Analysis: nothing to analyze yet' : 'Analysis: nothing analyzed yet' };
  const spoken = s.analysed >= s.library ? 'Analysis: up to date' : `Analysis: idle, ${n(s.analysed)} of ${n(s.library)} files analyzed`;
  return { tone: 'dim', text: null, mark, spoken };
}

export function attentionIcon(rows: AttentionRow[] | null): IconView {
  if (!rows) return { tone: 'dim', text: null, mark: false, spoken: 'Needs attention' };
  const total = attentionTotal(rows);
  if (total === 0) return { tone: 'dim', text: null, mark: false, spoken: 'Needs attention: nothing right now' };
  return { tone: 'needs', text: n(total), mark: false, spoken: `Needs attention: ${n(total)} to look at` };
}
