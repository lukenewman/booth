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
  /** This device's own id: its edits come back on the event stream under it. */
  deviceId: string;
}

class CloudSession {
  signedOut = $state(false);
  waiting = $state(false);
  status = $state<CloudStatus | null>(null);

  /**
   * Fetch the status. 'unreachable' is a network failure or a server error
   * (or an answer that isn't a status); a 401 also sets `signedOut`.
   */
  async refresh(): Promise<'ok' | 'signed_out' | 'unreachable'> {
    try {
      const res = await fetch('/api/cloud/v1/status');
      if (res.status === 401) { this.signedOut = true; return 'signed_out'; }
      if (!res.ok) return 'unreachable';
      const s = (await res.json()) as CloudStatus;
      this.status = s;
      this.signedOut = false;
      // No snapshot yet: nothing to read, so the app would only meet 503s.
      this.waiting = !s.snapshotAt;
      return 'ok';
    } catch {
      return 'unreachable';
    }
  }
}

export const cloudSession = new CloudSession();
