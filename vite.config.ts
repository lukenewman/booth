import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit()],
	// A second dev server (a throwaway one on a scratch library) sets BOOTH_VITE_CACHE_DIR to a
	// scratch folder, so its dependency optimising can't rewrite the cache `bun dev` uses and
	// reload that server. Unset: Vite's default.
	cacheDir: process.env.BOOTH_VITE_CACHE_DIR || 'node_modules/.vite',
	// Compile-time flag read by src/lib/cloudMode.ts.
	define: { 'import.meta.env.VITE_BOOTH_CLOUD': JSON.stringify(process.env.BOOTH_BUILD === 'cloud' ? '1' : '') }
});
