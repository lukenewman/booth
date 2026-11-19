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
`;

export function openStore(path: string) {
  const db = new Database(path, { create: true });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);

  const iso = (d: Date) => d.toISOString();
  const deviceRow = (r: { id: string; kind: DeviceKind; name: string; created_at: string; last_seen_at: string | null }): Device =>
    ({ id: r.id, kind: r.kind, name: r.name, createdAt: r.created_at, lastSeenAt: r.last_seen_at });

  function addDevice(kind: DeviceKind, name: string, now: Date): { token: string; device: Device } {
    const id = ulid();
    const token = randomToken();
    db.prepare(`INSERT INTO device (id, kind, name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)`).run(id, kind, name.slice(0, MAX_DEVICE_NAME), iso(now), iso(now));
    db.prepare(`INSERT INTO device_token (token_hash, device_id) VALUES (?, ?)`).run(hash(token), id);
    return { token, device: { id, kind, name: name.slice(0, MAX_DEVICE_NAME), createdAt: iso(now), lastSeenAt: iso(now) } };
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

    recover(code: string, deviceName: string, now = new Date()): { token: string } | null {
      return db.transaction(() => {
        const h = hash(normaliseCode(code));
        const r = db.prepare(`SELECT used_at FROM recovery_code WHERE code_hash = ?`).get(h) as { used_at: string | null } | null;
        if (!r || r.used_at) return null;
        db.prepare(`UPDATE recovery_code SET used_at = ? WHERE code_hash = ?`).run(iso(now), h);
        return { token: addDevice('desktop', deviceName, now).token };
      })();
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
