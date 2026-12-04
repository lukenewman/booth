import { AwsClient } from 'aws4fetch';

/**
 * Booth Cloud's object storage for cloud backup: one private bucket on an
 * S3-compatible service (Backblaze B2), spoken to path-style with SigV4.
 *
 * The Mac never gets the credentials: it gets presigned links that last
 * minutes. The cloud's own calls (head, list, delete, multipart bookkeeping)
 * are signed here. No call retries by itself; callers decide what a failure
 * means. Never log a link: it carries a signature.
 */

export interface StorageConfig { endpoint: string; region: string; bucket: string; keyId: string; appKey: string }

export interface ObjectStorage {
  presignPut(key: string, ttlSec: number): Promise<string>;
  presignGet(key: string, ttlSec: number): Promise<string>;
  createMultipart(key: string): Promise<string>;
  presignPart(key: string, uploadId: string, part: number, ttlSec: number): Promise<string>;
  listParts(key: string, uploadId: string): Promise<{ part: number; etag: string; size: number }[]>;
  completeMultipart(key: string, uploadId: string, parts: { part: number; etag: string }[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  listMultipartUploads(): Promise<{ key: string; uploadId: string; initiated: Date }[]>;
  /** The object's size, or null when there is none. */
  head(key: string): Promise<number | null>;
  list(prefix?: string): AsyncIterable<{ key: string; size: number }>;
  /** Deleting a key that isn't there is fine. */
  delete(key: string): Promise<void>;
}

const ENV = {
  endpoint: 'BOOTH_CLOUD_B2_ENDPOINT',
  region: 'BOOTH_CLOUD_B2_REGION',
  bucket: 'BOOTH_CLOUD_B2_BUCKET',
  keyId: 'BOOTH_CLOUD_B2_KEY_ID',
  appKey: 'BOOTH_CLOUD_B2_APP_KEY',
} as const;

/** All five variables, or null: backup routes then answer `no_storage`. */
export function storageConfigFromEnv(env: Record<string, string | undefined>): StorageConfig | null {
  const out: Partial<StorageConfig> = {};
  for (const [k, name] of Object.entries(ENV) as [keyof StorageConfig, string][]) {
    const v = env[name]?.trim();
    if (!v) return null;
    out[k] = v;
  }
  return { ...(out as StorageConfig), endpoint: out.endpoint!.replace(/\/+$/, '') };
}

function unescapeXml(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
/** First `<tag>…</tag>` inside `xml`, unescaped; null when absent. */
function tag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? unescapeXml(m[1]) : null;
}
function blocks(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]);
}

export function createStorage(cfg: StorageConfig, fetchImpl: typeof fetch = fetch): ObjectStorage {
  const aws = new AwsClient({ accessKeyId: cfg.keyId, secretAccessKey: cfg.appKey, service: 's3', region: cfg.region });
  const base = `${cfg.endpoint.replace(/\/+$/, '')}/${cfg.bucket}`;
  const url = (key: string, query: Record<string, string> = {}) => {
    const u = new URL(key ? `${base}/${key}` : `${base}/`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    return u;
  };

  async function presign(method: string, u: URL, ttlSec: number): Promise<string> {
    u.searchParams.set('X-Amz-Expires', String(Math.max(1, Math.floor(ttlSec))));
    const signed = await aws.sign(u.toString(), { method, aws: { signQuery: true } });
    return signed.url;
  }

  async function call(method: string, u: URL, body?: string): Promise<Response> {
    const req = await aws.sign(u.toString(), { method, body });
    return fetchImpl(req);
  }

  async function expectOk(res: Response, what: string): Promise<string> {
    const text = await res.text();
    // S3 can answer 200 with an <Error> body (a failed complete).
    if (!res.ok || /<Error>/.test(text)) {
      throw new Error(`storage ${what} failed: ${res.status} ${tag(text, 'Code') ?? ''}`.trim());
    }
    return text;
  }

  return {
    presignPut: (key, ttl) => presign('PUT', url(key), ttl),
    presignGet: (key, ttl) => presign('GET', url(key), ttl),
    presignPart: (key, uploadId, part, ttl) => presign('PUT', url(key, { partNumber: String(part), uploadId }), ttl),

    async createMultipart(key) {
      const xml = await expectOk(await call('POST', url(key, { uploads: '' })), 'create upload');
      const id = tag(xml, 'UploadId');
      if (!id) throw new Error('storage create upload answered no upload id');
      return id;
    },

    async listParts(key, uploadId) {
      const out: { part: number; etag: string; size: number }[] = [];
      let marker = '';
      for (;;) {
        const q: Record<string, string> = { uploadId };
        if (marker) q['part-number-marker'] = marker;
        const xml = await expectOk(await call('GET', url(key, q)), 'list parts');
        for (const b of blocks(xml, 'Part')) {
          out.push({ part: Number(tag(b, 'PartNumber')), etag: tag(b, 'ETag') ?? '', size: Number(tag(b, 'Size')) });
        }
        if (tag(xml, 'IsTruncated') !== 'true') return out;
        marker = tag(xml, 'NextPartNumberMarker') ?? '';
        if (!marker) throw new Error('storage list parts was cut short with no marker');
      }
    },

    async completeMultipart(key, uploadId, parts) {
      const body = '<CompleteMultipartUpload>' +
        [...parts].sort((a, b) => a.part - b.part)
          .map((p) => `<Part><PartNumber>${p.part}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`).join('') +
        '</CompleteMultipartUpload>';
      await expectOk(await call('POST', url(key, { uploadId }), body), 'complete upload');
    },

    async abortMultipart(key, uploadId) {
      const res = await call('DELETE', url(key, { uploadId }));
      if (res.status === 404) return;
      await expectOk(res, 'abort upload');
    },

    async listMultipartUploads() {
      const out: { key: string; uploadId: string; initiated: Date }[] = [];
      let keyMarker = '';
      let idMarker = '';
      for (;;) {
        const q: Record<string, string> = { uploads: '' };
        if (keyMarker) q['key-marker'] = keyMarker;
        if (idMarker) q['upload-id-marker'] = idMarker;
        const xml = await expectOk(await call('GET', url('', q)), 'list uploads');
        for (const b of blocks(xml, 'Upload')) {
          out.push({ key: tag(b, 'Key') ?? '', uploadId: tag(b, 'UploadId') ?? '', initiated: new Date(tag(b, 'Initiated') ?? 0) });
        }
        if (tag(xml, 'IsTruncated') !== 'true') return out;
        keyMarker = tag(xml, 'NextKeyMarker') ?? '';
        idMarker = tag(xml, 'NextUploadIdMarker') ?? '';
        if (!keyMarker && !idMarker) throw new Error('storage list uploads was cut short with no marker');
      }
    },

    async head(key) {
      const res = await call('HEAD', url(key));
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`storage head failed: ${res.status}`);
      return Number(res.headers.get('content-length') ?? 0);
    },

    async *list(prefix = '') {
      let token = '';
      for (;;) {
        const q: Record<string, string> = { 'list-type': '2', 'max-keys': '1000' };
        if (prefix) q.prefix = prefix;
        if (token) q['continuation-token'] = token;
        const xml = await expectOk(await call('GET', url('', q)), 'list');
        for (const b of blocks(xml, 'Contents')) yield { key: tag(b, 'Key') ?? '', size: Number(tag(b, 'Size')) };
        if (tag(xml, 'IsTruncated') !== 'true') return;
        token = tag(xml, 'NextContinuationToken') ?? '';
        // Stopping here would pass off part of the bucket as all of it.
        if (!token) throw new Error('storage list was cut short with no continuation token');
      }
    },

    async delete(key) {
      const res = await call('DELETE', url(key));
      if (res.status === 404) return;
      await expectOk(res, 'delete');
    },
  };
}
