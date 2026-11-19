/**
 * The phone app's standing with Booth Cloud. The page's gate reads these:
 * signed out → the sign-in screen; waiting → the Mac hasn't sent a library yet;
 * otherwise the app, with `status` behind the status line.
 */
export interface CloudStatus {
  snapshotAt: string | null;
  migration: string | null;
  editsThrough: number;
  latestEditId: number;
  waitingForMac: number;
  desktopAckAt: string | null;
}

class CloudSession {
  signedOut = $state(false);
  waiting = $state(false);
  status = $state<CloudStatus | null>(null);

  /** Fetch the status; a 401 sets `signedOut` (through the fetch wrapper). Returns whether it was answered. */
  async refresh(): Promise<boolean> {
    try {
      const res = await fetch('/api/cloud/v1/status');
      if (res.status === 401) { this.signedOut = true; return false; }
      if (!res.ok) return false;
      const s = (await res.json()) as CloudStatus;
      this.status = s;
      this.signedOut = false;
      // No snapshot yet: nothing to read, so the app would only meet 503s.
      this.waiting = !s.snapshotAt;
      return true;
    } catch {
      return false;
    }
  }
}

export const cloudSession = new CloudSession();
