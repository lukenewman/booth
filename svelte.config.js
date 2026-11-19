import adapterNode from '@sveltejs/adapter-node';
import adapterStatic from '@sveltejs/adapter-static';

const cloud = process.env.BOOTH_BUILD === 'cloud';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	compilerOptions: {
		// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
		runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
	},
	kit: {
		// adapter-node output is run under Bun (`bun start`), not Node: the DB
		// layer imports bun:sqlite, which only the Bun runtime provides.
		// BOOTH_BUILD=cloud builds the phone app as a static single-page app
		// for Booth Cloud to serve (cloud/public); the API routes aren't part of it.
		adapter: cloud
			? adapterStatic({ pages: 'cloud/public', assets: 'cloud/public', fallback: 'index.html', strict: false })
			: adapterNode()
	}
};

export default config;
