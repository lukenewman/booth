/** What this copy of booth runs on. */
let macos: string | null = null;

/** '15.2'; '0' if it can't be told. */
export function macosVersion(): string {
	if (macos !== null) return macos;
	try {
		const out = Bun.spawnSync(['/usr/bin/sw_vers', '-productVersion']).stdout.toString().trim();
		macos = /^\d{1,5}(\.\d{1,5}){0,2}$/.test(out) ? out : '0';
	} catch {
		macos = '0';
	}
	return macos;
}

export const chip = (): 'apple' | 'intel' => (process.arch === 'arm64' ? 'apple' : 'intel');

/** From the release tag; '0.0.0' in local builds. */
export const boothVersion = (): string => import.meta.env.VITE_BOOTH_VERSION || '0.0.0';
