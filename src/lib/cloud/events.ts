import { cloudSession } from './session.svelte';

type Listener = (change: { kind: 'edit' | 'snapshot'; id?: number }) => void;
const listeners = new Set<Listener>();

/** Run `fn` on every change the cloud reports. Returns the unsubscribe. */
export function onCloudChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Follow the cloud's event stream: each change refreshes the status and tells
 * the listeners (what's on screen reloads). On an error the stream is closed
 * and the status asked for: a 401 means signed out and the stream stays shut;
 * otherwise it reconnects after a backoff (1 s doubling to 30 s, reset once
 * open). Returns the stop.
 */
export function followCloudEvents(): () => void {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = 1000;
  let stopped = false;
  let reconnecting = false;
  const tell = (change: { kind: 'edit' | 'snapshot'; id?: number }) => {
    void cloudSession.refresh();
    for (const fn of listeners) fn(change);
  };

  const connect = () => {
    if (stopped || cloudSession.signedOut) return;
    source = new EventSource('/api/cloud/v1/events');
    source.onopen = () => {
      delay = 1000;
      // Changes made while the stream was down weren't announced: catch up once.
      if (reconnecting) tell({ kind: 'edit' });
      reconnecting = false;
    };
    source.addEventListener('change', (e) => {
      let change: { kind: 'edit' | 'snapshot'; id?: number } = { kind: 'edit' };
      try { change = JSON.parse((e as MessageEvent).data); } catch { /* keep the default */ }
      tell(change);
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
    source?.close();
    source = null;
  };
}
