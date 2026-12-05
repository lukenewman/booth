/**
 * Turning Booth Cloud backup on and off, and getting the library key for a run.
 *
 * Turning on the first time makes the library key, keeps it in the Keychain,
 * and makes eight recovery codes here that replace the cloud's own: only the
 * Mac's codes lock a copy of the key, so after this they're the only way back
 * in if the Mac is lost. Turning on again with the key still in the Keychain
 * makes no new codes. If the cloud already has a key check and the Keychain
 * holds no matching key, a recovery code is needed: it unlocks the key's copy
 * on the cloud, and since that code is now spent, a fresh set replaces them.
 *
 * Nothing here ever makes a new key while the cloud has a key check: backing
 * up under a second key would leave half the backup unreadable.
 */
import type { Database } from 'bun:sqlite';
import { addCloudDestination } from '../backup/library';
import { CloudBackupError, type CloudBackupClient } from './client';
import { deriveKeys, newLibraryKey, type LibraryKeys } from './keys';
import type { KeyStore } from './keystore';
import { codesForKey, deriveFromCode, RecoveryError, unlockKey } from './recovery';

export type EnableResult = { ok: true; codes: string[] | null } | { ok: false; needsCode: true } | { ok: false; error: string };

type Deps = { client: CloudBackupClient; keystore: KeyStore; account: string };

export const DETACHED_ERROR = 'This Mac was restored from Booth Cloud and isn’t syncing yet.';

export async function enableCloudBackup(db: Database, deps: Deps & { cloudUrl: string; detached?: boolean }, opts: { code?: string } = {}): Promise<EnableResult> {
  // A restored Mac touches neither the key copies nor the codes until it's confirmed.
  if (deps.detached) return { ok: false, error: DETACHED_ERROR };
  const { client, keystore, account } = deps;
  const st = await client.state();

  if (opts.code) {
    const { proof, wrapKey } = await deriveFromCode(opts.code);
    let key: Uint8Array;
    try {
      key = unlockKey(await client.keyFromCode(proof), wrapKey);
    } catch (e) {
      if ((e instanceof CloudBackupError && e.code === 'refused') || e instanceof RecoveryError) return { ok: false, error: 'wrong_code' };
      throw e;
    }
    const keys = deriveKeys(key);
    if (st.keyCheck && keys.check !== st.keyCheck) return { ok: false, error: 'That code belongs to a different backup.' };
    await keystore.set(account, key);
    const codes = await newCodes(client, key);
    await client.turnOn(keys.check);
    addCloudDestination(db, deps.cloudUrl);
    return { ok: true, codes };
  }

  const stored = await keystore.get(account);
  if (st.keyCheck) {
    if (!stored || deriveKeys(stored).check !== st.keyCheck) return { ok: false, needsCode: true };
    await client.turnOn(st.keyCheck);
    addCloudDestination(db, deps.cloudUrl);
    return { ok: true, codes: null };
  }

  const key = newLibraryKey();
  await keystore.set(account, key);
  const codes = await newCodes(client, key);
  await client.turnOn(deriveKeys(key).check);
  addCloudDestination(db, deps.cloudUrl);
  return { ok: true, codes };
}

async function newCodes(client: CloudBackupClient, key: Uint8Array): Promise<string[]> {
  const { codes, upload } = await codesForKey(key);
  await client.replaceRecovery(upload);
  return codes;
}

/**
 * The cloud stops counting this backup as on (its 90-day clock starts) and
 * Booth stops backing up there. The key stays in the Keychain, so turning on
 * again within 90 days picks up where it left off. `bestEffort` (when
 * disconnecting): a cloud that can't be reached doesn't stop it.
 */
export async function disableCloudBackup(db: Database, deps: { client: CloudBackupClient | null }, opts: { bestEffort?: boolean } = {}): Promise<void> {
  if (deps.client) {
    try {
      await deps.client.turnOff();
    } catch (e) {
      if (!opts.bestEffort) throw e;
      console.warn(`[cloud-backup] could not tell the cloud backup is off: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  db.prepare(`UPDATE backup_destination SET active = 0 WHERE kind = 'cloud'`).run();
}

/**
 * Connecting sets up a cloud nobody has claimed, so whatever an earlier cloud
 * held (even one at the same address) isn't there: forget the cloud
 * destination, its runs and what it recorded, so status doesn't claim files
 * are backed up until a run has put them there.
 */
export function forgetCloudBackupRecords(db: Database): void {
  db.transaction(() => {
    db.prepare(`DELETE FROM backup_destination WHERE kind = 'cloud'`).run();
    for (const t of ['cloud_file', 'cloud_extra', 'cloud_upload', 'backup_place']) db.prepare(`DELETE FROM ${t}`).run();
  })();
}

/** The key for a run: from the Keychain, and only if it's the cloud's. Never makes one. */
export async function loadKeys(deps: Deps): Promise<LibraryKeys | 'needs_code'> {
  const stored = await deps.keystore.get(deps.account);
  if (!stored) return 'needs_code';
  const keys = deriveKeys(stored);
  const st = await deps.client.state();
  if (st.keyCheck && st.keyCheck !== keys.check) return 'needs_code';
  return keys;
}
