import type { RequestHandler } from './$types';
import type { ReturnOutcome } from '$lib/server/sources/discogs/login';
import { discogsLogin } from '$lib/server/sources/discogs/login_live';

const PAGES: Record<ReturnOutcome, [heading: string, line: string]> = {
  connected: ['Booth is connected to Discogs', 'You can close this tab and go back to Booth.'],
  refused: ['Booth wasn’t connected', 'Discogs didn’t give Booth access. To try again, go back to Booth.'],
  stale: ['This login is out of date', 'Go back to Booth and log in again.'],
  unreachable: ['Booth couldn’t reach Discogs', 'Check your internet connection, then go back to Booth and try again.'],
  failed: ['Something went wrong', 'Go back to Booth and log in again.'],
};

/** Fixed words only: nothing from the request is ever put in the page. */
const page = ([heading, line]: [string, string]) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading}</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #111; color: #eee; font: 16px/1.5 -apple-system, system-ui, sans-serif; }
  main { max-width: 26rem; padding: 2rem; text-align: center; }
  h1 { margin: 0 0 .5rem; font-size: 1.375rem; font-weight: 600; }
  p { margin: 0; color: #aaa; }
</style>
</head>
<body><main><h1>${heading}</h1><p>${line}</p></main></body>
</html>
`;

/** Where Discogs sends the browser after approving (or refusing) Booth. */
export const GET: RequestHandler = async ({ url }) =>
  new Response(page(PAGES[await discogsLogin.finish(url.searchParams)]), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
