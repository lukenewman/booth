/** Sharing usage numbers with the real settings, library, clock and network (BOO-243). */
import { getDb } from '$lib/server/db';
import { env, setEnv } from '$lib/server/env';
import { analysisStatus } from '$lib/server/analysis/queue';
import { bandcampUsername } from '$lib/server/genres/bandcamp_env';
import { rekordboxXmlPath } from '$lib/server/library/rekordbox_env';
import { boothVersion, chip, macosVersion } from '$lib/server/machine';
import { writeSetting } from '$lib/server/settings';
import { savedLogin } from '$lib/server/sources/discogs/credentials';
import { collectReport } from './collect';
import { createSharing, usageTarget } from './sharing';

type Sharing = ReturnType<typeof createSharing>;
// On globalThis: a dev reload re-runs this module, and must not forget a send in flight or leave two timers.
const g = globalThis as typeof globalThis & { __boothUsage?: Sharing; __boothUsageTimers?: ReturnType<typeof setTimeout>[] };

export const connectedSources = () => ({
	itunes: !!env.ITUNES_XML_PATH?.trim(),
	discogs: savedLogin() !== null,
	rekordbox: !!rekordboxXmlPath(),
	bandcamp: !!bandcampUsername(),
});

/** Where usage numbers and feedback go. Baked into published releases only (vite.config.ts); null: nowhere. */
export const serviceTarget = () => usageTarget({ baked: import.meta.env.VITE_BOOTH_USAGE_URL || '', test: env.BOOTH_USAGE_TEST_URL, sandbox: env.BOOTH_SANDBOX === '1' });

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
				booth: boothVersion(),
				macos: macosVersion(),
				chip: chip(),
				connected: connectedSources(),
				analysis: analysisStatus(),
			}),
		target: serviceTarget(),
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
