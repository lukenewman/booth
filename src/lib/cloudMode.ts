/**
 * True in the phone app Booth Cloud serves (BOOTH_BUILD=cloud). Compile-time:
 * code behind `if (CLOUD)` never runs in the desktop app, and the build drops
 * what it can prove dead.
 *
 * That doesn't keep a module out of a bundle. Static imports land in both
 * builds, and a dynamic import behind this constant still gets its own chunk.
 * Code one side must not ship is loaded with a dynamic import behind the
 * literal `import.meta.env.VITE_BOOTH_CLOUD === '1'`, which the build folds
 * before it splits chunks: the phone's screens and passkey wrappers (the root
 * page and /pair) and the Mac's Booth Cloud panel with its QR-code library.
 * verify-cloud-build greps both outputs for them. The desktop bundle still
 * carries, unused, the small shared pieces: the cloud session, fetch wrapper,
 * event stream, status line and the "can't reach Booth Cloud" screen (static,
 * because it is what shows when the screens' chunk won't load).
 */
export const CLOUD: boolean = import.meta.env.VITE_BOOTH_CLOUD === '1';
