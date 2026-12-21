/** Errors in the page go to the server's log (BOO-353): the desktop app has no console to look in. */
import type { HandleClientError } from '@sveltejs/kit';
import { CLOUD } from '$lib/cloudMode';

/** Per page load, so an error on every frame can't flood the server. */
const MAX_SENT = 20;
let sent = 0;
let last = '';

function send(error: unknown): void {
	if (CLOUD || sent >= MAX_SENT) return;
	const e = error instanceof Error ? error : null;
	const message = e ? `${e.name}: ${e.message}` : String(error);
	// Harmless, and browsers raise it all the time.
	if (message === last || message.includes('ResizeObserver loop')) return;
	last = message;
	sent++;
	const stack = (e?.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 10).join('\n').replaceAll(location.origin, '');
	// A failure here is dropped: reporting it would come straight back.
	fetch('/api/log', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: message.slice(0, 1000), stack: stack.slice(0, 4000) }), keepalive: true }).catch(() => {});
}

window.addEventListener('error', (e) => send(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => send(e.reason));

export const handleError: HandleClientError = ({ error, status }) => {
	console.error(error);
	if (status !== 404) send(error);
};
