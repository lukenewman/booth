import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit()],
	// Compile-time flag read by src/lib/cloudMode.ts.
	define: { 'import.meta.env.VITE_BOOTH_CLOUD': JSON.stringify(process.env.BOOTH_BUILD === 'cloud' ? '1' : '') }
});
