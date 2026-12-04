/**
 * The library key and what's derived from it.
 *
 * One random 256-bit key per library, made on the Mac. Three values come from
 * it through HKDF, each under its own label so none can be computed from
 * another: the key that encrypts objects, the key that scrambles their names,
 * and a short "key check" the cloud stores so a Mac can tell whether the key
 * in its Keychain belongs to this backup without the cloud learning the key.
 *
 * Object names are an HMAC of the kind and the content hash, so neither the
 * storage service nor the cloud can tell which recordings someone holds: a
 * plain hash of a known release's audio would identify it.
 */
import { createHmac, hkdfSync, randomBytes } from 'node:crypto';

export interface LibraryKeys {
  key: Uint8Array;
  encKey: Uint8Array;
  nameKey: Uint8Array;
  check: string;
}

export type NamedKind = 'a' | 'w' | 't' | 'f';

export function newLibraryKey(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

function derive(key: Uint8Array, label: string, length: number): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', key, new Uint8Array(0), label, length));
}

export function deriveKeys(key: Uint8Array): LibraryKeys {
  if (key.length !== 32) throw new Error('library key must be 32 bytes');
  return {
    key,
    encKey: derive(key, 'booth/enc/v1', 32),
    nameKey: derive(key, 'booth/name/v1', 32),
    check: Buffer.from(derive(key, 'booth/check/v1', 16)).toString('hex'),
  };
}

export function objectName(keys: LibraryKeys, kind: NamedKind, plainSha256Hex: string): string {
  if (!/^[0-9a-f]{64}$/.test(plainSha256Hex)) throw new Error('object names take a sha256 in lower-case hex');
  const mac = createHmac('sha256', keys.nameKey).update(`${kind}\0${plainSha256Hex}`).digest('hex');
  return `${kind}/${mac}`;
}

export function snapshotName(id: string): string {
  return `db/${id}`;
}

export function logName(id: string, which: 'a' | 'p'): string {
  return `log/${id}-${which}`;
}
