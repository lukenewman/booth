// Preloaded by `bun verify` (package.json). Verify scripts run under plain Bun,
// outside Vite, where SvelteKit's `$env/dynamic/private` virtual module does
// not exist. An empty env here is what the dev server sees under `--bun` too:
// src/lib/server/env.ts then falls back to process.env.
import { plugin } from 'bun';

// Verify scripts run like `bun dev`: with Booth Cloud on (BOO-238). Outside Vite,
// import.meta.env is process.env and DEV is unset, so without this the Mac side
// reads no cloud connection. A script can still pass the flag at 0 itself.
process.env.VITE_BOOTH_CLOUD_FEATURE ??= '1';

plugin({
	name: 'sveltekit-env-shim',
	setup(build) {
		build.module('$env/dynamic/private', () => ({ exports: { env: {} }, loader: 'object' }));
	}
});
