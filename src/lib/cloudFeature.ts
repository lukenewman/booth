/**
 * Whether this build of the Mac app offers Booth Cloud at all (BOO-238).
 * Off in release builds until billing is in; on under `bun dev` and in any
 * build made off CI (desktop/build.sh sets VITE_BOOTH_CLOUD_FEATURE=1 unless
 * CI is set), so local, sandbox and dev builds keep it. Compile-time, like
 * CLOUD in cloudMode.ts.
 *
 * Off, the Mac has no Booth Cloud: cloudConfig() answers null (no sync, no
 * cloud backup, nothing connected), its API routes 404, and the hub hides it.
 * A saved connection stays in the settings file and comes back with the flag.
 * The phone app Booth Cloud serves doesn't read this.
 */
export const CLOUD_FEATURE: boolean = import.meta.env.DEV || import.meta.env.VITE_BOOTH_CLOUD_FEATURE === '1';
