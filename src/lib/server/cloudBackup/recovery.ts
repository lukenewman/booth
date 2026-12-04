/**
 * Recovery codes made on the Mac, and copies of the library key locked by them.
 *
 * The cloud's own recovery codes can't lock the key: the cloud makes them and
 * sees them in plain form at recovery. So turning on backup makes a fresh set
 * here, and from each code derives, slowly, two values: a proof the cloud
 * stores the hash of (as it does today), and a wrap key that locks a copy of
 * the library key. Only the proof and the locked copy leave the Mac. The
 * cloud alone therefore holds nothing that unlocks the key.
 *
 * Codes are 16 characters from the same alphabet the cloud uses (80 bits), so
 * the panel's grouping helper keeps working. They are read forgivingly: case,
 * spaces and dashes don't matter.
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CODE_LENGTH = 16;
const CODE_COUNT = 8;
const SCRYPT_SALT = 'booth-recovery-v1';
const SCRYPT_OPTS = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const COPY_AAD = Buffer.from('booth-key-copy-v1');
const NONCE_SIZE = 12;
const TAG_SIZE = 16;

export class RecoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecoveryError';
  }
}

function makeCode(): string {
  // 32 letters: the low five bits of a random byte pick each one uniformly.
  return Array.from(randomBytes(CODE_LENGTH), (b) => ALPHABET[b & 31]).join('');
}

export function makeRecoveryCodes(): string[] {
  const codes = new Set<string>();
  while (codes.size < CODE_COUNT) codes.add(makeCode());
  return [...codes];
}

export function normaliseCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}

export async function deriveFromCode(code: string): Promise<{ proof: string; wrapKey: Uint8Array }> {
  const normal = normaliseCode(code);
  const out = await new Promise<Buffer>((resolve, reject) =>
    scrypt(normal, SCRYPT_SALT, 64, SCRYPT_OPTS, (err, key) => (err ? reject(err) : resolve(key))),
  );
  return { proof: out.subarray(0, 32).toString('hex'), wrapKey: new Uint8Array(out.subarray(32, 64)) };
}

/** base64url(nonce ‖ AES-256-GCM(wrapKey, key) ‖ tag). */
export function lockKey(key: Uint8Array, wrapKey: Uint8Array): string {
  const nonce = randomBytes(NONCE_SIZE);
  const c = createCipheriv('aes-256-gcm', wrapKey, nonce, { authTagLength: TAG_SIZE });
  c.setAAD(COPY_AAD);
  return Buffer.concat([nonce, c.update(key), c.final(), c.getAuthTag()]).toString('base64url');
}

export function unlockKey(copy: string, wrapKey: Uint8Array): Uint8Array {
  const raw = Buffer.from(copy, 'base64url');
  if (raw.length !== NONCE_SIZE + 32 + TAG_SIZE) throw new RecoveryError('the locked key copy is damaged');
  try {
    const d = createDecipheriv('aes-256-gcm', wrapKey, raw.subarray(0, NONCE_SIZE), { authTagLength: TAG_SIZE });
    d.setAAD(COPY_AAD);
    d.setAuthTag(raw.subarray(raw.length - TAG_SIZE));
    return new Uint8Array(Buffer.concat([d.update(raw.subarray(NONCE_SIZE, raw.length - TAG_SIZE)), d.final()]));
  } catch {
    throw new RecoveryError('that recovery code does not unlock this key copy');
  }
}

/**
 * A fresh set of codes for `key`. `codes` are shown once and never stored;
 * `upload` (a proof and a locked copy per code, in the same order) goes to the
 * cloud.
 */
export async function codesForKey(key: Uint8Array): Promise<{ codes: string[]; upload: { proof: string; keyCopy: string }[] }> {
  const codes = makeRecoveryCodes();
  const upload = [];
  for (const code of codes) {
    const { proof, wrapKey } = await deriveFromCode(code);
    upload.push({ proof, keyCopy: lockKey(key, wrapKey) });
  }
  return { codes, upload };
}
