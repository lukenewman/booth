import { spawn } from 'node:child_process';
import { consumer, saveLogin } from './credentials';
import { createDiscogsLogin, type LoginDeps } from './login';

/**
 * The server opens the approval page, not the page itself: the page only learns
 * the address after a round trip, which browsers can treat as a pop-up, and the
 * desktop window would open it inside Booth. The server is always on this Mac.
 */
function openInBrowser(url: string): void {
  const p = spawn('open', [url], { stdio: 'ignore', detached: true });
  // Not fatal: the waiting screen links to the same page.
  p.on('error', () => {});
  p.unref();
}

const deps: LoginDeps = {
  consumer,
  fetch: (input, init) => fetch(input, init),
  open: openInBrowser,
  save: saveLogin,
  now: Date.now,
} as LoginDeps;

// On globalThis, like the sync timer, so a dev reload mid-login doesn't lose it.
// The parts are swapped for the reloaded ones: the old ones save to a stale copy of the settings.
interface Live { deps: LoginDeps; login: ReturnType<typeof createDiscogsLogin> }
const g = globalThis as typeof globalThis & { __boothDiscogsLogin?: Live };

function create(): Live {
  const live: Live = {
    deps,
    login: createDiscogsLogin({
      consumer: () => live.deps.consumer(),
      fetch: ((input, init) => live.deps.fetch(input, init)) as typeof fetch,
      open: (url) => live.deps.open(url),
      save: (login) => live.deps.save(login),
      now: () => live.deps.now(),
    }),
  };
  return live;
}

const live = (g.__boothDiscogsLogin ??= create());
live.deps = deps;

export const discogsLogin = live.login;
