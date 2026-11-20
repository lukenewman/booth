import { startAuthentication, startRegistration } from '@simplewebauthn/browser';

/** POST JSON to the cloud; the parsed body, or null on any failure (offline, refused, not JSON). */
async function post<T>(path: string, body?: unknown): Promise<T | null> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Save a passkey for this (signed-in) phone: 'saved'; 'cancelled' when the person dismissed the
 * browser's prompt (NotAllowedError); 'failed' otherwise (no WebAuthn here, or the cloud refused).
 */
export async function savePasskey(): Promise<'saved' | 'cancelled' | 'failed'> {
  const optionsJSON = await post<Parameters<typeof startRegistration>[0]['optionsJSON']>('/api/cloud/v1/passkey/register/options');
  if (!optionsJSON) return 'failed';
  let credential: Awaited<ReturnType<typeof startRegistration>>;
  try {
    credential = await startRegistration({ optionsJSON });
  } catch (e) {
    return e instanceof Error && e.name === 'NotAllowedError' ? 'cancelled' : 'failed';
  }
  return (await post('/api/cloud/v1/passkey/register/verify', { credential })) ? 'saved' : 'failed';
}

/** Sign in with a passkey saved on this phone. True once the cloud has set the sign-in cookie. */
export async function signInWithPasskey(): Promise<boolean> {
  const start = await post<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>('/api/cloud/v1/passkey/login/options');
  if (!start) return false;
  let credential: Awaited<ReturnType<typeof startAuthentication>>;
  try {
    credential = await startAuthentication({ optionsJSON: start.options });
  } catch {
    return false;
  }
  return !!(await post('/api/cloud/v1/passkey/login/verify', { challengeId: start.challengeId, credential }));
}
