/** Sharing usage numbers with the real settings, library, clock and network (BOO-243). */
import { getDb } from '$lib/server/db';
import { env, setEnv } from '$lib/server/env';
import { analysisStatus } from '$lib/server/analysis/queue';
import { bandcampUsername } from '$lib/server/genres/bandcamp_env';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { writeSetting } from '$lib/server/settings';
import { savedLogin } from '$lib/server/sources/discogs/credentials';
import { collectReport } from './collect';
import { createSharing, usageTarget } from './sharing';

let macos: string | null = null;
function macosVersion(): string {
	if (macos !== null) return macos;
	try {
		const out = Bun.spawnSync(['/usr/bin/sw_vers', '-productVersion']).stdout.toString().trim();
		macos = /^\d{1,5}(\.\d{1,5}){0,2}$/.test(out) ? out : '0';
	} catch {
		macos = '0';
	}
	return macos;
}

type Sharing = ReturnType<typeof createSharing>;
// On globalThis: a dev reload re-runs this module, and must not forget a send in flight or leave two timers.
const g = globalThis as typeof globalThis & { __boothUsage?: Sharing; __boothUsageTimers?: ReturnType<typeof setTimeout>[] };

export function usageSharing(): Sharing {
	return (g.__boothUsage ??= createSharing({
		read: (key) => env[key]?.trim() || undefined,
		write: (key, value) => {
			writeSetting(key, value);
			setEnv(key, value);
		},
		now: () => new Date(),
		report: (id) =>
			collectReport(getDb(), {
				id,
				now: new Date(),
				booth: import.meta.env.VITE_BOOTH_VERSION || '0.0.0',
				macos: macosVersion(),
				chip: process.arch === 'arm64' ? 'apple' : 'intel',
				connected: {
					itunes: !!env.ITUNES_XML_PATH?.trim(),
					discogs: savedLogin() !== null,
					rekordbox: !!rekordboxXmlPath(),
					bandcamp: !!bandcampUsername(),
				},
				analysis: analysisStatus(),
			}),
		// Baked into published releases only (vite.config.ts).
		target: usageTarget({ baked: import.meta.env.VITE_BOOTH_USAGE_URL || '', test: env.BOOTH_USAGE_TEST_URL, sandbox: env.BOOTH_SANDBOX === '1' }),
		fetch,
	}));
}

let started = false;
/** Looks once an hour, starting a minute in, whether the week's report is due. */
export function startUsageOnce(): void {
	if (started) return;
	started = true;
	for (const t of g.__boothUsageTimers ?? []) clearTimeout(t);
	const tick = () =>
		void usageSharing()
			.tick()
			.catch(() => console.warn('[usage] could not save when the next weekly report is due'));
	g.__boothUsageTimers = [setTimeout(tick, 60_000), setInterval(tick, 60 * 60_000)];
	// Never what keeps the process alive.
	for (const t of g.__boothUsageTimers) (t as unknown as { unref?: () => void }).unref?.();
}
