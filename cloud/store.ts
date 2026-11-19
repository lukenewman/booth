import { Database } from 'bun:sqlite';
import { timingSafeEqual } from 'node:crypto';
import { ulid } from 'ulid';
import type { EditBody } from '../src/lib/server/edits/types';

/**
 * Booth Cloud's own data, apart from the library copy: the one account, its
 * devices and their tokens, short-lived pairing codes, recovery codes, and the
 * log of edits waiting for (or already sent to) the Mac.
 *
 * Secrets are stored only as SHA-256 hashes, so a copy of this file can't sign
 * anyone in. There is one account per server in milestone 1.
 */

export type DeviceKind = 'desktop' | 'phone';
export interface Device { id: string; kind: DeviceKind; name: string; createdAt: string; lastSeenAt: string | null }
export interface LoggedEdit { id: number; at: string; origin: string; body: EditBody }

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
    db.prepare(`INSERT INTO device (id, kind, name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)`).run(id, kind, name.slice(0, 80), iso(now), iso(now));
    db.prepare(`INSERT INTO device_token (token_hash, device_id) VALUES (?, ?)`).run(hash(token), id);
    return { token, device: { id, kind, name: name.slice(0, 80), createdAt: iso(now), lastSeenAt: iso(now) } };
  }

  return {
    setup(secret: string, expectedSecret: string | undefined, deviceName: string, now = new Date()) {
      if (!expectedSecret) return { ok: false as const, status: 403 as const, error: 'this server has no setup secret' };
      if (!sameSecret(secret, expectedSecret)) return { ok: false as const, status: 403 as const, error: 'wrong setup secret' };
      return db.transaction(() => {
        if (db.prepare(`SELECT 1 FROM account`).get()) return { ok: false as const, status: 409 as const, error: 'already set up' };
        db.prepare(`INSERT INTO account (id, created_at) VALUES (1, ?)`).run(iso(now));
        const { token } = addDevice('desktop', deviceName, now);
        const recoveryCodes = Array.from({ length: 8 }, () => randomCode(10));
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
      const code = randomCode(8);
      const expiresAt = iso(new Date(now.getTime() + PAIRING_MS));
      db.prepare(`INSERT INTO pairing_code (code_hash, expires_at) VALUES (?, ?)`).run(hash(code), expiresAt);
      return { code, expiresAt };
    },

    claimPairingCode(code: string, deviceName: string, now = new Date()): { token: string; device: Device } | null {
      return db.transaction(() => {
        const r = db.prepare(`SELECT expires_at, used_at FROM pairing_code WHERE code_hash = ?`).get(hash(code.toUpperCase())) as { expires_at: string; used_at: string | null } | null;
        if (!r || r.used_at || Date.parse(r.expires_at) < now.getTime()) return null;
        db.prepare(`UPDATE pairing_code SET used_at = ? WHERE code_hash = ?`).run(iso(now), hash(code.toUpperCase()));
        return addDevice('phone', deviceName, now);
      })();
    },

    recover(code: string, deviceName: string, now = new Date()): { token: string } | null {
      return db.transaction(() => {
        const r = db.prepare(`SELECT used_at FROM recovery_code WHERE code_hash = ?`).get(hash(code)) as { used_at: string | null } | null;
        if (!r || r.used_at) return null;
        db.prepare(`UPDATE recovery_code SET used_at = ? WHERE code_hash = ?`).run(iso(now), hash(code));
        return { token: addDevice('desktop', deviceName, now).token };
      })();
    },

    listDevices(): Device[] {
      return (db.prepare(`SELECT id, kind, name, created_at, last_seen_at FROM device WHERE revoked_at IS NULL ORDER BY created_at`).all() as Parameters<typeof deviceRow>[0][]).map(deviceRow);
    },

    revokeDevice(id: string, now = new Date()): boolean {
      return db.prepare(`UPDATE device SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(iso(now), id).changes > 0;
    },

    appendEdit(e: { at: string; origin: string; body: EditBody; deviceId: string }, now = new Date()): number {
      const r = db.prepare(`INSERT INTO edit_log (at, origin, body, device_id, received_at) VALUES (?, ?, ?, ?, ?)`)
        .run(e.at, e.origin, JSON.stringify(e.body), e.deviceId, iso(now));
      return Number(r.lastInsertRowid);
    },

    editsAfter(id: number, limit = 500): LoggedEdit[] {
      return (db.prepare(`SELECT id, at, origin, body FROM edit_log WHERE id > ? ORDER BY id LIMIT ?`).all(id, limit) as { id: number; at: string; origin: string; body: string }[])
        .map((r) => ({ id: r.id, at: r.at, origin: r.origin, body: JSON.parse(r.body) as EditBody }));
    },

    latestEditId(): number {
      return (db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM edit_log`).get() as { n: number }).n;
    },

    setDesktopAck(id: number, now = new Date()): void {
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
