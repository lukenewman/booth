import { cloudSession } from './session.svelte';
import { toast } from '$lib/stores/toast.svelte';

/**
 * A request header that marks a fetch the person didn't ask for (a release's
 * photos and videos loading in the background): a needs_mac answer to it is
 * left to the caller, with no toast. Harmless on the Mac, which ignores it.
 */
export const BACKGROUND_HEADER = 'booth-background';

let installed = false;
let lastNeedsMac = 0;

/**
 * Cloud mode only: watch every response for the cloud's three standing answers
 * and route them to the gate, whoever made the request. The response itself is
 * returned unchanged, so existing callers keep working as they do on the Mac.
 *  - 401 signed_out → the sign-in screen;
 *  - 409 needs_mac → "This needs your Mac." (once per burst, not per request;
 *    never for a request marked with BACKGROUND_HEADER);
 *  - 503 waiting_for_mac → the waiting screen.
 */
function isBackground(input: RequestInfo | URL, init?: RequestInit): boolean {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  return headers.get(BACKGROUND_HEADER) === '1';
}

export function installCloudFetch(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const original = window.fetch.bind(window);
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const res = await original(input, init);
    if (res.status === 401 || res.status === 409 || res.status === 503) {
      const error = await res.clone().json().then((b: { error?: unknown }) => b?.error).catch(() => null);
      if (res.status === 401 && error === 'signed_out') cloudSession.signedOut = true;
      else if (res.status === 409 && error === 'needs_mac' && !isBackground(input, init)) {
        const now = Date.now();
        if (now - lastNeedsMac > 3000) toast.show('This needs your Mac.');
        lastNeedsMac = now;
      } else if (res.status === 503 && error === 'waiting_for_mac') cloudSession.waiting = true;
    }
    return res;
  };
  // Bun's types add fetch.preconnect; browsers have no such member to keep.
  window.fetch = wrapped as typeof window.fetch;
}
