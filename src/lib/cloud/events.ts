import { cloudSession } from './session.svelte';

interface Change { kind: 'edit' | 'snapshot'; id?: number; device?: string }
type Listener = () => void;
const listeners = new Set<Listener>();

/** Run `fn` when what's on screen should reload (changes from elsewhere, settled). Returns the unsubscribe. */
export function onCloudChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Changes are gathered for this long before acting, so a burst of edits costs one reload. */
const SETTLE_MS = 500;
/** ...but never longer than this after the first of them, so a steady stream still reloads. */
const MAX_WAIT_MS = 2000;

/**
 * Follow the cloud's event stream. Every change refreshes the status (the
 * waiting-for-your-Mac count moves with this phone's own edits too); changes
 * made elsewhere (another device, or a snapshot, which names none) also tell
 * the listeners to reload what's on screen. This phone's own edits are already
 * on its screen, so their echoes don't. Both settle for SETTLE_MS first, and
 * act at most MAX_WAIT_MS after the first change of a steady stream.
 *
 * On an error the stream is closed and the status asked for: a 401 means
 * signed out and the stream stays shut; otherwise it reconnects after a backoff
 * (1 s doubling to 30 s, reset once open). Returns the stop.
 */
export function followCloudEvents(): () => void {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settle: ReturnType<typeof setTimeout> | null = null;
  /** When the first change still waiting to be acted on arrived. */
  let firstQueuedAt = 0;
  let reloadScreen = false;
  let delay = 1000;
  let stopped = false;
  let reconnecting = false;

  const queue = (fromElsewhere: boolean) => {
    reloadScreen ||= fromElsewhere;
    if (settle) clearTimeout(settle);
    else firstQueuedAt = Date.now();
    const wait = Math.max(0, Math.min(SETTLE_MS, firstQueuedAt + MAX_WAIT_MS - Date.now()));
    settle = setTimeout(() => {
      settle = null;
      const reload = reloadScreen;
      reloadScreen = false;
      if (stopped) return;
      void cloudSession.refresh();
      if (reload) for (const fn of listeners) fn();
    }, wait);
  };

  const connect = () => {
    if (stopped || cloudSession.signedOut) return;
    source = new EventSource('/api/cloud/v1/events');
    source.onopen = () => {
      delay = 1000;
      // Changes made while the stream was down weren't announced: catch up once.
      if (reconnecting) queue(true);
      reconnecting = false;
    };
    source.addEventListener('change', (e) => {
      let change: Change = { kind: 'edit' };
      try { change = JSON.parse((e as MessageEvent).data); } catch { /* treat as a change from elsewhere */ }
      const own = !!change.device && change.device === cloudSession.status?.deviceId;
      queue(!own);
    });
    source.onerror = () => {
      source?.close();
      source = null;
      if (stopped) return;
      reconnecting = true;
      void cloudSession.refresh().then(() => {
        if (stopped || cloudSession.signedOut) return;
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30_000);
      });
    };
  };

  connect();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (settle) clearTimeout(settle);
    source?.close();
    source = null;
  };
}
