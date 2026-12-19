import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// Booth's Discogs key, compiled into release builds' server code only (read by
// sources/discogs/credentials.ts). Set on the server environment, never the shared `define`
// below: Vite copies that one into page code that mentions import.meta.env. `bun dev` reads
// the key from .env at runtime, and the cloud build has no use for it.
const discogsKey = (name: string) => JSON.stringify((process.env.BOOTH_BUILD !== 'cloud' && process.env[name]) || '');

export default defineConfig(({ command }) => ({
	plugins: [sveltekit()],
	// A second dev server (a throwaway one on a scratch library) sets BOOTH_VITE_CACHE_DIR to a
	// scratch folder, so its dependency optimising can't rewrite the cache `bun dev` uses and
	// reload that server. Unset: Vite's default.
	cacheDir: process.env.BOOTH_VITE_CACHE_DIR || 'node_modules/.vite',
	// Compile-time flag read by src/lib/cloudMode.ts.
	define: { 'import.meta.env.VITE_BOOTH_CLOUD': JSON.stringify(process.env.BOOTH_BUILD === 'cloud' ? '1' : '') },
	environments: {
		ssr: {
			define: command !== 'build' ? {} : {
				'import.meta.env.BOOTH_DISCOGS_KEY': discogsKey('DISCOGS_CONSUMER_KEY'),
				'import.meta.env.BOOTH_DISCOGS_SECRET': discogsKey('DISCOGS_CONSUMER_SECRET')
			}
		}
	}
}));
