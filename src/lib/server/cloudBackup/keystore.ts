/**
 * Where the Mac keeps the library key: the macOS Keychain, or memory in tests.
 *
 * The Keychain is driven through `security -i` with commands written to its
 * stdin, so the key never appears in a process list. Entries live under one
 * service, keyed by cloud address and data folder, so the sandbox app's key
 * never collides with the real app's and a different cloud is a different key.
 */
export interface KeyStore {
  get(account: string): Promise<Uint8Array | null>;
  set(account: string, key: Uint8Array): Promise<void>;
  delete(account: string): Promise<void>;
}

export function keyAccount(cloudUrl: string, dataDir: string): string {
  return `${cloudUrl} ${dataDir}`;
}

export function memoryKeyStore(): KeyStore {
  const keys = new Map<string, Uint8Array>();
  return {
    async get(account) { const k = keys.get(account); return k ? new Uint8Array(k) : null; },
    async set(account, key) { keys.set(account, new Uint8Array(key)); },
    async delete(account) { keys.delete(account); },
  };
}

/** errSecItemNotFound, which `security` reports as exit status 44. */
const NOT_FOUND = 44;

function quoted(value: string, what: string): string {
  if (!value || /["\\\r\n]/.test(value)) throw new Error(`the Keychain ${what} can't contain quotes, backslashes or line breaks`);
  return `"${value}"`;
}

async function security(command: string): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn(['security', '-i'], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  proc.stdin.write(`${command}\n`);
  await proc.stdin.end();
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
}

export function keychainKeyStore(service = 'Booth library key'): KeyStore {
  const s = quoted(service, 'service');
  return {
    async get(account) {
      const r = await security(`find-generic-password -s ${s} -a ${quoted(account, 'account')} -w`);
      if (r.code === NOT_FOUND) return null;
      if (r.code !== 0) throw new Error(`could not read the library key from the Keychain: ${r.err.trim()}`);
      const hex = r.out.trim();
      if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('the Keychain entry for the library key is not a key');
      return new Uint8Array(Buffer.from(hex, 'hex'));
    },
    async set(account, key) {
      if (key.length !== 32) throw new Error('library key must be 32 bytes');
      const r = await security(`add-generic-password -U -s ${s} -a ${quoted(account, 'account')} -w ${Buffer.from(key).toString('hex')}`);
      if (r.code !== 0) throw new Error(`could not save the library key in the Keychain: ${r.err.trim()}`);
    },
    async delete(account) {
      const r = await security(`delete-generic-password -s ${s} -a ${quoted(account, 'account')}`);
      if (r.code !== 0 && r.code !== NOT_FOUND) throw new Error(`could not remove the library key from the Keychain: ${r.err.trim()}`);
    },
  };
}
