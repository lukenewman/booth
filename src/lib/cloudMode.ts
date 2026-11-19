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
 * carries the small shared pieces: the cloud session, fetch wrapper, event
 * stream and status line.
 */
export const CLOUD: boolean = import.meta.env.VITE_BOOTH_CLOUD === '1';
