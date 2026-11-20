/**
 * The phone app's own screens: signed out (with the passkey sign-in) and
 * waiting for the Mac. The page loads this only in the cloud build, behind the
 * literal build flag, so the desktop bundle carries none of it (nor the
 * WebAuthn library the sign-in screen pulls in). "Can't reach Booth Cloud" is
 * imported statically instead: it is what shows when this chunk won't load.
 */
export { default as SignIn } from '$lib/components/cloud/SignIn.svelte';
export { default as Waiting } from '$lib/components/cloud/Waiting.svelte';
