/**
 * True in the phone app Booth Cloud serves (BOOTH_BUILD=cloud). Compile-time,
 * so the desktop build carries none of the cloud-only paths.
 */
export const CLOUD: boolean = import.meta.env.VITE_BOOTH_CLOUD === '1';
