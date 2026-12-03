// Preloaded by `bun verify` (package.json). Verify scripts run under plain Bun,
// outside Vite, where SvelteKit's `$env/dynamic/private` virtual module does
// not exist. An empty env here is what the dev server sees under `--bun` too:
// src/lib/server/env.ts then falls back to process.env.
import { plugin } from 'bun';

plugin({
	name: 'sveltekit-env-shim',
	setup(build) {
		build.module('$env/dynamic/private', () => ({ exports: { env: {} }, loader: 'object' }));
	}
});
