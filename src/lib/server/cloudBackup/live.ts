/**
 * Booth Cloud backup wired to the real cloud connection, the Keychain and the
 * app's folders. The key is read from the Keychain once and kept in memory
 * (per cloud and data folder); the backup's online state is cached so the
 * status route can answer without a network call.
 *
 * Online means: connected to a cloud, this Mac not detached, the key loaded
 * and matching the cloud's key check, and the cloud answered the sync loop in
 * the last two minutes. The state says which of these is missing.
 */
import type { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { journalPath, playlistJournalPath } from '../backup/index';
import { backupPlaces } from '../backup/runner';
import { cloudConfig } from '../cloud/config';
import { cloudSyncStatus } from '../cloud/live';
import { analysisDir } from '../analysis/store';
import { resolvedArtworkRoot } from '../library/artworkPath';
import { env } from '../env';
import { CloudBackupError, createBackupClient, type CloudBackupClient } from './client';
import type { LibraryKeys } from './keys';
import { keyAccount, keychainKeyStore, type KeyStore } from './keystore';
import type { CloudBackupDeps } from './run';
import type { RestoreDeps } from './restore';
import { audioFingerprint } from '../library/fingerprint';
import { loadKeys } from './setup';

export const PAUSED_MESSAGE = 'Enter a recovery code to keep backing up.';
export const UNREACHABLE_MESSAGE = 'Booth Cloud can’t be reached.';
const DETACHED_MESSAGE = 'This Mac reads the backup only until it’s confirmed as your Mac.';
export const RESTORED_MESSAGE = 'This Mac was restored from Booth Cloud and isn’t syncing yet.';
const ANSWERED_WITHIN_MS = 2 * 60_000;
const RECHECK_MS = 30_000;

type Cached = { account: string | null; keys: LibraryKeys | null; needsCode: boolean; problem: string | null; checkedAt: number };
const g = globalThis as typeof globalThis & { __boothCloudBackup?: Cached; __boothKeyStore?: KeyStore };
const cache: Cached = (g.__boothCloudBackup ??= { account: null, keys: null, needsCode: false, problem: null, checkedAt: 0 });

export function keystore(): KeyStore {
  return (g.__boothKeyStore ??= keychainKeyStore());
}

/** The Keychain entry for this cloud and data folder (the sandbox app's never collides with the real one). */
export function currentAccount(url: string): string {
  return keyAccount(url, dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db')));
}

export function liveClient(): { client: CloudBackupClient; url: string; account: string } | null {
  const cfg = cloudConfig();
  return cfg ? { client: createBackupClient(cfg), url: cfg.url, account: currentAccount(cfg.url) } : null;
}

/** Forget the cached key and state (turned on or off, connected elsewhere, a code entered). */
export function resetCloudBackupState(): void {
  Object.assign(cache, { account: null, keys: null, needsCode: false, problem: null, checkedAt: 0 });
}

export function cloudBackupState(): { online: boolean; needsCode: boolean; problem: string | null } {
  const cfg = cloudConfig();
  if (!cfg) return { online: false, needsCode: false, problem: 'Not connected to Booth Cloud.' };
  if (cfg.detached) return { online: false, needsCode: false, problem: RESTORED_MESSAGE };
  const fresh = cache.account === currentAccount(cfg.url);
  if (fresh && cache.needsCode) return { online: false, needsCode: true, problem: PAUSED_MESSAGE };
  if (fresh && cache.problem) return { online: false, needsCode: false, problem: cache.problem };
  const lastOk = cloudSyncStatus().lastOkAt;
  if (!lastOk || Date.now() - Date.parse(lastOk) > ANSWERED_WITHIN_MS) return { online: false, needsCode: false, problem: UNREACHABLE_MESSAGE };
  if (!fresh || !cache.keys) return { online: false, needsCode: false, problem: 'Checking the backup key…' };
  return { online: true, needsCode: false, problem: null };
}

/** Load the key if it isn't, at most every 30 s while it can't be: what the status route calls. */
export async function refreshCloudBackupState(db: Database, opts: { force?: boolean } = {}): Promise<void> {
  const live = liveClient();
  if (!live || cloudConfig()?.detached) return;
  if (!db.prepare(`SELECT 1 FROM backup_destination WHERE kind = 'cloud' AND active = 1`).get()) return;
  if (!opts.force && cache.account === live.account && cache.keys) return;
  if (!opts.force && cache.account === live.account && Date.now() - cache.checkedAt < RECHECK_MS) return;
  await keysFor(live);
}

async function keysFor(live: { client: CloudBackupClient; account: string }): Promise<LibraryKeys | 'needs_code' | 'offline'> {
  if (cache.account === live.account && cache.keys) return cache.keys;
  Object.assign(cache, { account: live.account, keys: null, needsCode: false, problem: null, checkedAt: Date.now() });
  try {
    const k = await loadKeys({ client: live.client, keystore: keystore(), account: live.account });
    if (k === 'needs_code') { cache.needsCode = true; return k; }
    cache.keys = k;
    return k;
  } catch (e) {
    cache.problem = e instanceof CloudBackupError && e.code === 'detached' ? DETACHED_MESSAGE : null;
    if (!(e instanceof CloudBackupError)) console.warn(`[cloud-backup] could not load the backup key: ${e instanceof Error ? e.message : String(e)}`);
    return 'offline';
  }
}

export async function liveCloudBackupDeps(db: Database): Promise<CloudBackupDeps | 'needs_code' | 'offline'> {
  const live = liveClient();
  // A restored Mac backs up nothing until it's confirmed: no upload, no used-list, no clock moved.
  if (!live || cloudConfig()?.detached) return 'offline';
  const keys = await keysFor(live);
  if (keys === 'needs_code' || keys === 'offline') return keys;
  return {
    client: live.client,
    keys,
    snapshotDb: (to) => db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`),
    logs: { annotations: journalPath(), playlists: playlistJournalPath() },
    extraRoots: { artwork: resolvedArtworkRoot(), analysis: analysisDir() },
    places: backupPlaces(db),
  };
}

/**
 * What a restore needs: the client and the key. Unlike a backup run it doesn't need the sync loop
 * to have answered lately, and a detached Mac may restore (downloading is reading).
 */
export async function liveRestoreDeps(): Promise<RestoreDeps | 'needs_code' | 'offline'> {
  const live = liveClient();
  if (!live) return 'offline';
  try {
    const k = await loadKeys({ client: live.client, keystore: keystore(), account: live.account });
    if (k === 'needs_code') return k;
    return { client: live.client, keys: k, fingerprint: audioFingerprint };
  } catch (e) {
    if (!(e instanceof CloudBackupError)) console.warn(`[cloud-backup] could not load the backup key: ${e instanceof Error ? e.message : String(e)}`);
    return 'offline';
  }
}
