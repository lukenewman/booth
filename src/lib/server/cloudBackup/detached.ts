/**
 * Getting a backup's key onto another Mac, and making that Mac the one.
 *
 * Recovering spends one recovery code: the cloud signs this Mac in detached
 * and hands back the key copy that code locks, which is unlocked here and put
 * in the Keychain. Only then is the connection saved, marked detached, so
 * this Mac reads from the cloud (snapshots, objects) but doesn't sync, back
 * up or touch the codes. A test restore onto the sandbox stays like that.
 *
 * "This is my Mac now" claims the desktop (the cloud signs the other Mac
 * out), replaces the codes (one was spent recovering), then clears the flag
 * and starts the ordinary sync, which carries on from the restored database's
 * place in the edit log, so phone edits since the snapshot come down.
 */
import { CloudBackupError, recoverWithCode, type CloudBackupClient } from './client';
import { deriveKeys } from './keys';
import { keyAccount, type KeyStore } from './keystore';
import { codesForKey, deriveFromCode, RecoveryError, unlockKey } from './recovery';

export type RecoverResult = { ok: true } | { ok: false; error: 'wrong_code' | 'no_backup' | 'unreachable' };

export async function recoverOnThisMac(deps: {
  url: string;
  code: string;
  deviceName: string;
  keystore: KeyStore;
  dataDir: string;
  fetch?: typeof fetch;
  save(settings: Record<string, string>): void;
}): Promise<RecoverResult> {
  const url = deps.url.replace(/\/+$/, '');
  const { proof, wrapKey } = await deriveFromCode(deps.code);
  let got: { token: string; keyCopy: string | null };
  try {
    got = await recoverWithCode(url, proof, deps.deviceName, deps.fetch);
  } catch (e) {
    if (e instanceof CloudBackupError && e.code === 'offline') return { ok: false, error: 'unreachable' };
    if (e instanceof CloudBackupError) return { ok: false, error: 'wrong_code' };
    throw e;
  }
  if (!got.keyCopy) return { ok: false, error: 'no_backup' };
  let key: Uint8Array;
  try {
    key = unlockKey(got.keyCopy, wrapKey);
  } catch (e) {
    if (e instanceof RecoveryError) return { ok: false, error: 'wrong_code' };
    throw e;
  }
  await deps.keystore.set(keyAccount(url, deps.dataDir), key);
  deps.save({ BOOTH_CLOUD_URL: url, BOOTH_CLOUD_TOKEN: got.token, BOOTH_CLOUD_DETACHED: '1' });
  return { ok: true };
}

export async function confirmThisMac(deps: {
  client: CloudBackupClient;
  key: Uint8Array;
  save(settings: Record<string, string>): void;
  startSync(): Promise<void> | void;
}): Promise<{ codes: string[] }> {
  const st = await deps.client.state();
  if (st.keyCheck && st.keyCheck !== deriveKeys(deps.key).check) throw new Error('The key on this Mac isn’t this cloud’s backup key.');
  // Claiming again is harmless, so a failure after it (replacing the codes) can simply be retried.
  await deps.client.claimThisMac();
  const { codes, upload } = await codesForKey(deps.key);
  await deps.client.replaceRecovery(upload);
  deps.save({ BOOTH_CLOUD_DETACHED: '' });
  await deps.startSync();
  return { codes };
}
