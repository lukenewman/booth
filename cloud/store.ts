import { Database } from 'bun:sqlite';
import { timingSafeEqual } from 'node:crypto';
import { ulid } from 'ulid';
import type { EditBody } from '../src/lib/server/edits/types';

/**
 * Booth Cloud's own data, apart from the library copy: the one account, its
 * devices and their tokens, short-lived pairing codes, recovery codes, and the
 * log of edits waiting for (or already sent to) the Mac.
 *
 * Device tokens are 256-bit and stored as SHA-256 hashes; recovery codes are
 * 80-bit; a copy of this file doesn't reveal tokens. There is one account per
 * server in milestone 1.
 */

export type DeviceKind = 'desktop' | 'phone';
export interface Device { id: string; kind: DeviceKind; name: string; createdAt: string; lastSeenAt: string | null }
/** A passkey belongs to one device; revoking the device revokes it. */
export interface Passkey { deviceId: string; publicKey: Uint8Array; counter: number; transports: string[] | undefined }
export interface LoggedEdit { id: number; at: string; origin: string; body: EditBody }

/** Device names are cut to this many characters, here and by the server. */
export const MAX_DEVICE_NAME = 80;
const PHONE_IDLE_MS = 90 * 86_400_000;
const PAIRING_MS = 5 * 60_000;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function randomToken(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url');
}
function randomCode(length: number): string {
  const b = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(b, (x) => BASE32[x % 32]).join('');
}
/** Recovery codes may be typed or shown grouped: ignore case, spaces and dashes. */
function normaliseCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}
function hash(secret: string): string {
  return new Bun.CryptoHasher('sha256').update(secret).digest('hex');
}
/** Constant-time string compare, so the setup secret can't be guessed by timing. */
function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(hash(a), 'hex');
  const y = Buffer.from(hash(b), 'hex');
  return timingSafeEqual(x, y);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS device (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('desktop','phone')), name TEXT NOT NULL,
  created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS device_token (token_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES device(id));
CREATE TABLE IF NOT EXISTS pairing_code (code_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE IF NOT EXISTS recovery_code (code_hash TEXT PRIMARY KEY, used_at TEXT);
CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS edit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, origin TEXT NOT NULL, body TEXT NOT NULL,
  device_id TEXT NOT NULL, received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS passkey (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES device(id), public_key BLOB NOT NULL,
  counter INTEGER NOT NULL, transports TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backup_object (name TEXT PRIMARY KEY, size INTEGER NOT NULL, uploaded_at TEXT NOT NULL, unused_since TEXT);
CREATE TABLE IF NOT EXISTS backup_upload (upload_id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, started_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS backup_used_list (list_id TEXT PRIMARY KEY, started_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS backup_used (list_id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (list_id, name));
CREATE TABLE IF NOT EXISTS backup_download (day TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
`;

/** Columns added after the first release, added to an existing cloud.db on open. */
const ADDED_COLUMNS: [table: string, column: string, decl: string][] = [
  ['recovery_code', 'key_copy', 'TEXT'],
  ['device', 'detached', 'INTEGER NOT NULL DEFAULT 0'],
];

/** Objects the used-list covers; snapshots (`db/`) and logs (`log/`) are kept by retention instead. */
const LISTED_KINDS = `substr(name, 1, 2) IN ('a/', 't/', 'w/', 'f/')`;

export interface BackupState { on: boolean; keyCheck: string | null; offSince: string | null }

export function openStore(path: string) {
  const db = new Database(path, { create: true });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  for (const [table, column, decl] of ADDED_COLUMNS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }

  const iso = (d: Date) => d.toISOString();
  const deviceRow = (r: { id: string; kind: DeviceKind; name: string; created_at: string; last_seen_at: string | null }): Device =>
    ({ id: r.id, kind: r.kind, name: r.name, createdAt: r.created_at, lastSeenAt: r.last_seen_at });

  function addDevice(kind: DeviceKind, name: string, now: Date, detached = false): { token: string; device: Device } {
    const id = ulid();
    const token = randomToken();
    db.prepare(`INSERT INTO device (id, kind, name, created_at, last_seen_at, detached) VALUES (?, ?, ?, ?, ?, ?)`).run(id, kind, name.slice(0, MAX_DEVICE_NAME), iso(now), iso(now), detached ? 1 : 0);
    db.prepare(`INSERT INTO device_token (token_hash, device_id) VALUES (?, ?)`).run(hash(token), id);
    return { token, device: { id, kind, name: name.slice(0, MAX_DEVICE_NAME), createdAt: iso(now), lastSeenAt: iso(now) } };
  }

  function readBackupState(): BackupState {
    const r = db.prepare(`SELECT value FROM state WHERE key = 'backup'`).get() as { value: string } | null;
    return r ? (JSON.parse(r.value) as BackupState) : { on: false, keyCheck: null, offSince: null };
  }
  function writeBackupState(st: BackupState): void {
    db.prepare(`INSERT INTO state (key, value) VALUES ('backup', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(st));
  }

  return {
    setup(secret: string, expectedSecret: string | undefined, deviceName: string, now = new Date()) {
      if (!expectedSecret) return { ok: false as const, status: 403 as const, error: 'this server has no setup secret' };
      if (!sameSecret(secret, expectedSecret)) return { ok: false as const, status: 403 as const, error: 'wrong setup secret' };
      return db.transaction(() => {
        if (db.prepare(`SELECT 1 FROM account`).get()) return { ok: false as const, status: 409 as const, error: 'already set up' };
        db.prepare(`INSERT INTO account (id, created_at) VALUES (1, ?)`).run(iso(now));
        const { token } = addDevice('desktop', deviceName, now);
        const recoveryCodes = Array.from({ length: 8 }, () => randomCode(16));
        for (const c of recoveryCodes) db.prepare(`INSERT INTO recovery_code (code_hash) VALUES (?)`).run(hash(c));
        return { ok: true as const, token, recoveryCodes };
      })();
    },

    authenticate(token: string, now = new Date()): Device | null {
      const r = db.prepare(
        `SELECT d.id, d.kind, d.name, d.created_at, d.last_seen_at FROM device_token t JOIN device d ON d.id = t.device_id
          WHERE t.token_hash = ? AND d.revoked_at IS NULL`,
      ).get(hash(token)) as Parameters<typeof deviceRow>[0] | null;
      if (!r) return null;
      if (r.kind === 'phone' && r.last_seen_at && now.getTime() - Date.parse(r.last_seen_at) > PHONE_IDLE_MS) return null;
      db.prepare(`UPDATE device SET last_seen_at = ? WHERE id = ?`).run(iso(now), r.id);
      return deviceRow({ ...r, last_seen_at: iso(now) });
    },

    createPairingCode(now = new Date()): { code: string; expiresAt: string } {
      db.prepare(`DELETE FROM pairing_code WHERE used_at IS NULL`).run();
      db.prepare(`DELETE FROM pairing_code WHERE expires_at < ?`).run(iso(now));
      const code = randomCode(8);
      const expiresAt = iso(new Date(now.getTime() + PAIRING_MS));
      db.prepare(`INSERT INTO pairing_code (code_hash, expires_at) VALUES (?, ?)`).run(hash(code), expiresAt);
      return { code, expiresAt };
    },

    claimPairingCode(code: string, deviceName: string, now = new Date()): { token: string; device: Device } | null {
      return db.transaction(() => {
        const h = hash(normaliseCode(code));
        const r = db.prepare(`SELECT expires_at FROM pairing_code WHERE code_hash = ?`).get(h) as { expires_at: string } | null;
        if (!r) return null;
        db.prepare(`DELETE FROM pairing_code WHERE code_hash = ?`).run(h);
        if (Date.parse(r.expires_at) < now.getTime()) return null;
        return addDevice('phone', deviceName, now);
      })();
    },

    /**
     * Sign a new desktop in with a recovery code: the cloud's own `code`, or the `proof` a
     * Mac-made code stretches to (hashed as given). The device starts detached: read-only
     * towards the cloud until it claims the desktop. `keyCopy` is null for the cloud's codes.
     */
    recover(input: { code?: string; proof?: string }, deviceName: string, now = new Date()): { token: string; keyCopy: string | null } | null {
      const h = input.code ? hash(normaliseCode(input.code)) : input.proof ? hash(input.proof) : null;
      if (!h) return null;
      return db.transaction(() => {
        const r = db.prepare(`SELECT used_at, key_copy FROM recovery_code WHERE code_hash = ?`).get(h) as { used_at: string | null; key_copy: string | null } | null;
        if (!r || r.used_at) return null;
        db.prepare(`UPDATE recovery_code SET used_at = ? WHERE code_hash = ?`).run(iso(now), h);
        return { token: addDevice('desktop', deviceName, now, true).token, keyCopy: r.key_copy };
      })();
    },

    /** Replace every recovery code with the Mac's: the hash of each proof and its locked key copy. */
    replaceRecoveryCodes(codes: { proof: string; keyCopy: string }[]): void {
      db.transaction(() => {
        db.prepare(`DELETE FROM recovery_code`).run();
        const ins = db.prepare(`INSERT INTO recovery_code (code_hash, key_copy) VALUES (?, ?)`);
        for (const c of codes) ins.run(hash(c.proof), c.keyCopy);
      })();
    },

    recoveryLeft(): { left: number; withKey: number } {
      return db.prepare(`SELECT COUNT(*) AS left, COUNT(key_copy) AS withKey FROM recovery_code WHERE used_at IS NULL`).get() as { left: number; withKey: number };
    },

    /** An attached Mac that lost its Keychain spends a code for its key copy; null when unknown, used or without one. */
    spendForKey(proof: string, now = new Date()): string | null {
      const h = hash(proof);
      return db.transaction(() => {
        const r = db.prepare(`SELECT key_copy FROM recovery_code WHERE code_hash = ? AND used_at IS NULL AND key_copy IS NOT NULL`).get(h) as { key_copy: string } | null;
        if (!r) return null;
        db.prepare(`UPDATE recovery_code SET used_at = ? WHERE code_hash = ?`).run(iso(now), h);
        return r.key_copy;
      })();
    },

    isDetached(deviceId: string): boolean {
      return !!(db.prepare(`SELECT detached FROM device WHERE id = ?`).get(deviceId) as { detached: number } | null)?.detached;
    },

    /** "This is my Mac now": sign every other desktop out, attach this one. Returns the ids signed out. */
    claimDesktop(deviceId: string, now = new Date()): string[] {
      return db.transaction(() => {
        const others = (db.prepare(`SELECT id FROM device WHERE kind = 'desktop' AND revoked_at IS NULL AND id != ?`).all(deviceId) as { id: string }[]).map((r) => r.id);
        for (const id of others) {
          db.prepare(`UPDATE device SET revoked_at = ? WHERE id = ?`).run(iso(now), id);
          db.prepare(`DELETE FROM passkey WHERE device_id = ?`).run(id);
        }
        db.prepare(`UPDATE device SET detached = 0 WHERE id = ?`).run(deviceId);
        return others;
      })();
    },

    // ---- Cloud backup: object records, upload sessions, used-lists, state ----

    heldObjects(names: string[]): string[] {
      if (names.length === 0) return [];
      return (db.prepare(`SELECT name FROM backup_object WHERE name IN (SELECT value FROM json_each(?))`).all(JSON.stringify(names)) as { name: string }[]).map((r) => r.name);
    },

    /** Held names with their sizes; names not held are left out. */
    heldSizes(names: string[]): { name: string; size: number }[] {
      if (names.length === 0) return [];
      return db.prepare(`SELECT name, size FROM backup_object WHERE name IN (SELECT value FROM json_each(?))`).all(JSON.stringify(names)) as { name: string; size: number }[];
    },

    /**
     * Charge `bytes` of download links to today, if the last `windowDays` days (today included)
     * stay within `max(floor, multiple × bytes held)`. Checked and charged in one transaction.
     * Refused: `until` is the first day it would fit, or null if it never would.
     */
    chargeDownload(bytes: number, now: Date, a: { windowDays: number; multiple: number; floor: number }): { ok: true } | { ok: false; until: string | null } {
      const day = (d: Date) => iso(d).slice(0, 10);
      const today = day(now);
      const first = day(new Date(now.getTime() - (a.windowDays - 1) * 86_400_000));
      return db.transaction(() => {
        db.prepare(`DELETE FROM backup_download WHERE day < ?`).run(first);
        const held = (db.prepare(`SELECT COALESCE(SUM(size), 0) AS n FROM backup_object`).get() as { n: number }).n;
        const allowance = Math.max(a.floor, a.multiple * held);
        const days = db.prepare(`SELECT day, bytes FROM backup_download ORDER BY day`).all() as { day: string; bytes: number }[];
        let used = days.reduce((n, r) => n + r.bytes, 0);
        if (used + bytes <= allowance) {
          db.prepare(`INSERT INTO backup_download (day, bytes) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET bytes = bytes + excluded.bytes`).run(today, bytes);
          return { ok: true as const };
        }
        if (bytes > allowance) return { ok: false as const, until: null };
        for (const r of days) {
          used -= r.bytes;
          if (used + bytes <= allowance) return { ok: false as const, until: day(new Date(Date.parse(`${r.day}T00:00:00Z`) + a.windowDays * 86_400_000)) };
        }
        return { ok: false as const, until: null };
      })();
    },

    /** Record (or re-record) a completed upload; it's in use again. */
    recordObject(name: string, size: number, now = new Date()): void {
      db.prepare(`INSERT INTO backup_object (name, size, uploaded_at, unused_since) VALUES (?, ?, ?, NULL)
        ON CONFLICT(name) DO UPDATE SET size = excluded.size, uploaded_at = excluded.uploaded_at, unused_since = NULL`).run(name, size, iso(now));
    },

    objectSize(name: string): number | null {
      return (db.prepare(`SELECT size FROM backup_object WHERE name = ?`).get(name) as { size: number } | null)?.size ?? null;
    },

    dropObject(name: string): void {
      db.prepare(`DELETE FROM backup_object WHERE name = ?`).run(name);
    },

    objectsUnusedBefore(cutoff: Date): string[] {
      return (db.prepare(`SELECT name FROM backup_object WHERE unused_since IS NOT NULL AND unused_since < ? ORDER BY name`).all(iso(cutoff)) as { name: string }[]).map((r) => r.name);
    },

    allObjects(): { name: string; size: number }[] {
      return db.prepare(`SELECT name, size FROM backup_object ORDER BY name`).all() as { name: string; size: number }[];
    },

    objectRecords(prefix: string): { name: string; size: number; uploadedAt: string }[] {
      return db.prepare(`SELECT name, size, uploaded_at AS uploadedAt FROM backup_object WHERE substr(name, 1, ?) = ? ORDER BY name DESC`).all(prefix.length, prefix) as { name: string; size: number; uploadedAt: string }[];
    },

    /** Snapshot names past the newest `keep` (ULIDs sort by time), oldest first. */
    snapshotsBeyond(keep: number): string[] {
      return (db.prepare(`SELECT name FROM backup_object WHERE substr(name, 1, 3) = 'db/' ORDER BY name DESC LIMIT -1 OFFSET ?`).all(keep) as { name: string }[])
        .map((r) => r.name).reverse();
    },

    startUpload(uploadId: string, name: string, size: number, now = new Date()): void {
      db.prepare(`INSERT OR REPLACE INTO backup_upload (upload_id, name, size, started_at) VALUES (?, ?, ?, ?)`).run(uploadId, name, size, iso(now));
    },

    upload(uploadId: string): { name: string; size: number } | null {
      return db.prepare(`SELECT name, size FROM backup_upload WHERE upload_id = ?`).get(uploadId) as { name: string; size: number } | null;
    },

    /** The Mac is still working on this upload: it isn't abandoned yet. */
    touchUpload(uploadId: string, now = new Date()): void {
      db.prepare(`UPDATE backup_upload SET started_at = ? WHERE upload_id = ?`).run(iso(now), uploadId);
    },

    endUpload(uploadId: string): void {
      db.prepare(`DELETE FROM backup_upload WHERE upload_id = ?`).run(uploadId);
    },

    uploadsStartedBefore(cutoff: Date): string[] {
      return (db.prepare(`SELECT upload_id FROM backup_upload WHERE started_at < ?`).all(iso(cutoff)) as { upload_id: string }[]).map((r) => r.upload_id);
    },

    startUsedList(now = new Date()): string {
      const id = ulid();
      db.prepare(`INSERT INTO backup_used_list (list_id, started_at) VALUES (?, ?)`).run(id, iso(now));
      return id;
    },

    /** False for an unknown (or finished, or dropped) list. */
    addUsed(listId: string, names: string[]): boolean {
      return db.transaction(() => {
        if (!db.prepare(`SELECT 1 FROM backup_used_list WHERE list_id = ?`).get(listId)) return false;
        const ins = db.prepare(`INSERT OR IGNORE INTO backup_used (list_id, name) VALUES (?, ?)`);
        for (const n of names) ins.run(listId, n);
        return true;
      })();
    },

    /**
     * The list is complete: start the clock on every audio, tag, whole and file object it
     * leaves out, and stop it on those it names. The list is then dropped. Null when unknown.
     */
    finishUsedList(listId: string, now = new Date()): { nowUnused: number; backInUse: number } | null {
      return db.transaction(() => {
        if (!db.prepare(`SELECT 1 FROM backup_used_list WHERE list_id = ?`).get(listId)) return null;
        const nowUnused = db.prepare(`UPDATE backup_object SET unused_since = ? WHERE unused_since IS NULL AND ${LISTED_KINDS}
          AND name NOT IN (SELECT name FROM backup_used WHERE list_id = ?)`).run(iso(now), listId).changes;
        const backInUse = db.prepare(`UPDATE backup_object SET unused_since = NULL WHERE unused_since IS NOT NULL AND ${LISTED_KINDS}
          AND name IN (SELECT name FROM backup_used WHERE list_id = ?)`).run(listId).changes;
        db.prepare(`DELETE FROM backup_used WHERE list_id = ?`).run(listId);
        db.prepare(`DELETE FROM backup_used_list WHERE list_id = ?`).run(listId);
        return { nowUnused, backInUse };
      })();
    },

    /** Drop lists started before `cutoff` that were never finished. */
    dropUsedListsBefore(cutoff: Date): number {
      return db.transaction(() => {
        const ids = (db.prepare(`SELECT list_id FROM backup_used_list WHERE started_at < ?`).all(iso(cutoff)) as { list_id: string }[]).map((r) => r.list_id);
        for (const id of ids) {
          db.prepare(`DELETE FROM backup_used WHERE list_id = ?`).run(id);
          db.prepare(`DELETE FROM backup_used_list WHERE list_id = ?`).run(id);
        }
        return ids.length;
      })();
    },

    backupState: readBackupState,

    /**
     * Backup on, under this key. Every clock stops: snapshots and logs are kept by retention
     * while backup is on, and the next finished used-list restarts the clocks of what's really
     * unused. Stopping only some would let in-use audio go if that list were late.
     */
    setBackupOn(keyCheck: string): void {
      db.transaction(() => {
        writeBackupState({ on: true, keyCheck, offSince: null });
        db.prepare(`UPDATE backup_object SET unused_since = NULL WHERE unused_since IS NOT NULL`).run();
      })();
    },

    /** Backup off: everything stays, and every object without a clock starts one. */
    setBackupOff(now = new Date()): void {
      db.transaction(() => {
        const st = readBackupState();
        writeBackupState({ on: false, keyCheck: st.keyCheck, offSince: st.on || !st.offSince ? iso(now) : st.offSince });
        db.prepare(`UPDATE backup_object SET unused_since = ? WHERE unused_since IS NULL`).run(iso(now));
      })();
    },

    clearKeyCheck(): void {
      writeBackupState({ ...readBackupState(), keyCheck: null });
    },

    lastHousekeeping(): string | null {
      return (db.prepare(`SELECT value FROM state WHERE key = 'backup_housekeeping'`).get() as { value: string } | null)?.value ?? null;
    },

    setLastHousekeeping(at: Date): void {
      db.prepare(`INSERT INTO state (key, value) VALUES ('backup_housekeeping', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(iso(at));
    },

    listDevices(): Device[] {
      return (db.prepare(`SELECT id, kind, name, created_at, last_seen_at FROM device WHERE revoked_at IS NULL ORDER BY created_at`).all() as Parameters<typeof deviceRow>[0][]).map(deviceRow);
    },

    revokeDevice(id: string, now = new Date()): boolean {
      return db.transaction(() => {
        if (db.prepare(`UPDATE device SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(iso(now), id).changes === 0) return false;
        db.prepare(`DELETE FROM passkey WHERE device_id = ?`).run(id);
        return true;
      })();
    },

    /** False when that credential id is already registered. */
    addPasskey(deviceId: string, cred: { id: string; publicKey: Uint8Array; counter: number; transports?: string[] }, now = new Date()): boolean {
      return db.prepare(`INSERT INTO passkey (id, device_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
        .run(cred.id, deviceId, cred.publicKey, cred.counter, cred.transports ? JSON.stringify(cred.transports) : null, iso(now)).changes > 0;
    },

    /** The passkey, or null when there is none or its device is revoked. */
    passkeyById(id: string): Passkey | null {
      const r = db.prepare(
        `SELECT p.device_id, p.public_key, p.counter, p.transports FROM passkey p JOIN device d ON d.id = p.device_id
          WHERE p.id = ? AND d.revoked_at IS NULL`,
      ).get(id) as { device_id: string; public_key: Uint8Array; counter: number; transports: string | null } | null;
      if (!r) return null;
      return { deviceId: r.device_id, publicKey: new Uint8Array(r.public_key), counter: r.counter, transports: r.transports ? (JSON.parse(r.transports) as string[]) : undefined };
    },

    /** A device's passkeys, to keep it from registering the same authenticator twice. */
    passkeysOf(deviceId: string): { id: string; transports: string[] | undefined }[] {
      return (db.prepare(`SELECT id, transports FROM passkey WHERE device_id = ? ORDER BY created_at`).all(deviceId) as { id: string; transports: string | null }[])
        .map((r) => ({ id: r.id, transports: r.transports ? (JSON.parse(r.transports) as string[]) : undefined }));
    },

    /**
     * Move the sign counter forward. False when it would not move (a replay, or a racing sign-in
     * with the same count); authenticators that never count (always 0) are let through.
     */
    updatePasskeyCounter(id: string, counter: number): boolean {
      return db.prepare(`UPDATE passkey SET counter = ? WHERE id = ? AND (counter < ? OR (counter = 0 AND ? = 0))`).run(counter, id, counter, counter).changes > 0;
    },

    /** A new token for an existing, unrevoked device (a passkey sign-in); its other tokens stay valid. */
    mintToken(deviceId: string, now = new Date()): string | null {
      return db.transaction(() => {
        if (db.prepare(`UPDATE device SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`).run(iso(now), deviceId).changes === 0) return null;
        const token = randomToken();
        db.prepare(`INSERT INTO device_token (token_hash, device_id) VALUES (?, ?)`).run(hash(token), deviceId);
        return token;
      })();
    },

    appendEdit(e: { at: string; origin: string; body: EditBody; deviceId: string }, now = new Date()): number {
      const r = db.prepare(`INSERT INTO edit_log (at, origin, body, device_id, received_at) VALUES (?, ?, ?, ?, ?)`)
        .run(e.at, e.origin, JSON.stringify(e.body), e.deviceId, iso(now));
      return Number(r.lastInsertRowid);
    },

    editsAfter(id: number, limit = 500): LoggedEdit[] {
      return (db.prepare(`SELECT id, at, origin, body FROM edit_log WHERE id > ? ORDER BY id LIMIT ?`).all(id, Math.min(1000, Math.max(1, Math.floor(limit)))) as { id: number; at: string; origin: string; body: string }[])
        .map((r) => ({ id: r.id, at: r.at, origin: r.origin, body: JSON.parse(r.body) as EditBody }));
    },

    latestEditId(): number {
      return (db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM edit_log`).get() as { n: number }).n;
    },

    setDesktopAck(id: number, now = new Date()): void {
      // Never go backwards, never ahead of the log: an ack past what we hold could let unseen edits be pruned.
      const current = this.desktopAck().id;
      const next = Math.min(Math.max(current, Math.floor(id) || 0), this.latestEditId());
      if (next <= current) return;
      id = next;
      db.prepare(`INSERT INTO state (key, value) VALUES ('desktop_ack', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .run(JSON.stringify({ id, at: iso(now) }));
    },

    desktopAck(): { id: number; at: string | null } {
      const r = db.prepare(`SELECT value FROM state WHERE key = 'desktop_ack'`).get() as { value: string } | null;
      return r ? (JSON.parse(r.value) as { id: number; at: string }) : { id: 0, at: null };
    },

    pruneEdits(olderThan: Date): number {
      const ack = (db.prepare(`SELECT value FROM state WHERE key = 'desktop_ack'`).get() as { value: string } | null);
      const ackId = ack ? (JSON.parse(ack.value) as { id: number }).id : 0;
      return db.prepare(`DELETE FROM edit_log WHERE id <= ? AND received_at < ?`).run(ackId, iso(olderThan)).changes;
    },

    close(): void {
      db.close();
    },
  };
}

export type Store = ReturnType<typeof openStore>;
