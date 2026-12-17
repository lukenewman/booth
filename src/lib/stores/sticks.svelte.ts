/**
 * The sticks the sidebar lists: remembered sticks with their status, and new
 * drives that could become sticks. Polled every few seconds, since a stick can
 * be plugged in at any time. `available` stays false where there's no sticks
 * API (Booth Cloud, the phone), which hides the whole section.
 */
export interface StickVolume { mountPoint: string; name: string; uuid: string; fsType: string; totalBytes: number; freeBytes: number; stickId: string | null; hasRekordboxExport: boolean; recordLost?: boolean }
export type StickJob =
  | { state: 'analysing'; waiting: number }
  | { state: 'syncing'; progress: { phase: string; done: number; total: number; current?: string; bytesDone?: number; bytesTotal?: number } }
  | { state: 'choosing'; rows: ChoiceRow[] }
  | { state: 'done'; result: { copied: number; removed: number; kept: number; reanalysed: number; conversions: number; rekordboxRemoved?: number; reused?: number; leftInOldFolders?: string[]; skipped: { label: string; reason: string }[]; failed: { label: string; reason: string }[]; fromPlayers?: FromPlayers }; at: string }
  | { state: 'problem'; problem: { kind: string; reason?: string; needed?: number; free?: number; canClearFolders?: boolean; files?: string[]; message?: string; copied?: number }; at: string };
/** What a drive held before it was set up, matched to Booth's playlists by name (BOO-269). */
export interface FoundOnStick {
  folders: { path: string; name: string; parent: string | null; playlistId: string | null }[];
  rekordbox: { playlists: number; matched: number } | null;
  playlistIds: string[];
}
export interface StickSummary { id: string; name: string; mounted: StickVolume | null; behind: number; lastSyncedAt: string | null; job: StickJob | null }

class SticksStore {
  available = $state(false);
  sticks = $state<StickSummary[]>([]);
  volumes = $state<StickVolume[]>([]);
  private timer: ReturnType<typeof setInterval> | null = null;

  async load() {
    try {
      const r = await fetch('/api/sticks');
      if (!r.ok) {
        // No sticks API here (Booth Cloud, the phone): hide the section and stop asking.
        // Any other failure (a drive half-read while it changes) keeps what we had,
        // or the section blinks out of the rail (BOO-268).
        if (r.status === 404) {
          this.available = false;
          if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
          }
        }
        return;
      }
      const body = (await r.json()) as { sticks: StickSummary[]; volumes: StickVolume[] };
      this.sticks = body.sticks;
      this.volumes = body.volumes;
      this.available = true;
    } catch {
      // Offline or no server: keep what we had.
    }
  }

  start() {
    if (this.timer) return;
    void this.load();
    this.timer = setInterval(() => void this.load(), 5000);
  }
}

export const sticks = new SticksStore();

export const isRunning = (j: StickJob | null) => j?.state === 'analysing' || j?.state === 'syncing' || j?.state === 'choosing';

/** A cue or grid as the stick holds it (rekordbox's clock): pads 0–7 are A–H, num −1 a memory cue. */
export interface StickCue { num: number; ms: number; endMs: number | null; name: string; colour: number | null }
export interface StickGrid { tempoCenti: number; firstBeatMs: number; firstBeatInBar: number; offsetMs: number; variable: boolean }
export interface ChoiceVersion { cues: StickCue[]; grid: StickGrid | null }
/** A track changed on the player and in Booth: the sync waits for a pick (BOO-212). */
export interface ChoiceRow { fileId: string; trackId: string; label: string; reason: 'both' | 'unknown'; booth: ChoiceVersion | null; player: ChoiceVersion }

type Named = { trackId: string; label: string };
/** What a sync brought home from the players (BOO-212). Absent in results from before it. */
export interface FromPlayers {
  cues: Named[];
  grids: Named[];
  notPinned: Named[];
  held: (Named & { reason: 'unknown-sections' | 'both' | 'unknown' | 'lists-changed' | 'variable-nudge' })[];
  unreadable: { label: string; reason: string }[];
}
