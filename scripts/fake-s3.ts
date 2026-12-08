/**
 * A local stand-in for B2's S3-compatible API, for tests. Path-style
 * `/<bucket>/<key>`, in memory, one bucket. Every request's SigV4 signature
 * (Authorization header or presigned query) is checked by re-signing with
 * aws4fetch; expired presigned links get 403. Every request is recorded so a
 * test can show what the storage service saw.
 *
 * Covers only what Booth Cloud uses: object PUT/GET (Range)/HEAD/DELETE,
 * ListObjectsV2, and multipart create/upload part/list parts/complete/abort/
 * list uploads. Non-final parts must be at least 5 MiB, as S3 requires.
 */
import { AwsClient } from 'aws4fetch';

const MIN_PART = 5 * 1024 * 1024;

export interface FakeS3 {
  endpoint: string;
  objects: Map<string, Uint8Array>;
  uploads: Map<string, { key: string; parts: Map<number, Uint8Array>; startedAt: Date }>;
  requests: { method: string; path: string; query: string; body: Uint8Array }[];
  /** The next `n` requests answer `status` (default 500) without doing anything. */
  failNext(n: number, status?: number): void;
  stop(): void;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const md5 = (b: Uint8Array) => `"${new Bun.CryptoHasher('md5').update(b).digest('hex')}"`;
const xml = (body: string, status = 200) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, { status, headers: { 'content-type': 'application/xml' } });
const error = (status: number, code: string) => xml(`<Error><Code>${code}</Code></Error>`, status);

/** `20261203T100000Z` → Date. */
function amzDate(s: string): Date {
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  return m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : new Date(NaN);
}

export function startFakeS3(opts: { accessKeyId: string; secretAccessKey: string; bucket: string; region?: string; now?: () => Date }): FakeS3 {
  const region = opts.region ?? 'us-east-1';
  const now = opts.now ?? (() => new Date());
  const signer = new AwsClient({ accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey, service: 's3', region });
  const objects = new Map<string, Uint8Array>();
  const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array>; startedAt: Date }>();
  const requests: FakeS3['requests'] = [];
  let failing = 0;
  let failStatus = 500;

  async function signatureOk(req: Request, u: URL): Promise<boolean> {
    const qsig = u.searchParams.get('X-Amz-Signature');
    if (qsig) {
      const cred = u.searchParams.get('X-Amz-Credential') ?? '';
      if (cred.split('/')[0] !== opts.accessKeyId) return false;
      const datetime = u.searchParams.get('X-Amz-Date') ?? '';
      const expires = Number(u.searchParams.get('X-Amz-Expires') ?? 0);
      const signedAt = amzDate(datetime);
      if (Number.isNaN(signedAt.getTime()) || signedAt.getTime() + expires * 1000 < now().getTime()) return false;
      const copy = new URL(u);
      copy.searchParams.delete('X-Amz-Signature');
      const signed = await signer.sign(copy.toString(), { method: req.method, aws: { signQuery: true, datetime } });
      return new URL(signed.url).searchParams.get('X-Amz-Signature') === qsig;
    }
    const auth = req.headers.get('authorization') ?? '';
    const m = auth.match(/Credential=([^/]+)\/[^,]+, SignedHeaders=([^,]+), Signature=([0-9a-f]+)/);
    if (!m || m[1] !== opts.accessKeyId) return false;
    const datetime = req.headers.get('x-amz-date') ?? '';
    const headers: Record<string, string> = {};
    for (const h of m[2].split(';')) if (h !== 'host') headers[h] = req.headers.get(h) ?? '';
    const signed = await signer.sign(u.toString(), { method: req.method, headers, aws: { datetime } });
    return signed.headers.get('authorization') === auth;
  }

  async function handle(req: Request): Promise<Response> {
    const u = new URL(req.url);
    const body = new Uint8Array(await req.arrayBuffer());
    requests.push({ method: req.method, path: u.pathname, query: u.search, body });
    if (failing > 0) { failing--; return error(failStatus, 'InjectedFailure'); }
    if (!(await signatureOk(req, u))) return error(403, 'AccessDenied');

    const prefix = `/${opts.bucket}`;
    if (u.pathname !== prefix && !u.pathname.startsWith(`${prefix}/`)) return error(404, 'NoSuchBucket');
    const key = decodeURIComponent(u.pathname.slice(prefix.length + 1));
    const q = u.searchParams;

    if (!key) {
      if (req.method === 'GET' && q.get('list-type') === '2') {
        const p = q.get('prefix') ?? '';
        const max = Math.min(1000, Number(q.get('max-keys') ?? 1000) || 1000);
        const after = q.get('continuation-token') ? atob(q.get('continuation-token')!) : '';
        const keys = [...objects.keys()].filter((k) => k.startsWith(p) && k > after).sort();
        const page = keys.slice(0, max);
        const truncated = keys.length > max;
        return xml(`<ListBucketResult><IsTruncated>${truncated}</IsTruncated>` +
          page.map((k) => `<Contents><Key>${esc(k)}</Key><Size>${objects.get(k)!.byteLength}</Size></Contents>`).join('') +
          (truncated ? `<NextContinuationToken>${btoa(page[page.length - 1])}</NextContinuationToken>` : '') +
          `</ListBucketResult>`);
      }
      if (req.method === 'GET' && q.has('uploads')) {
        return xml(`<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>` +
          [...uploads].filter(([, up]) => up.key.startsWith(q.get('prefix') ?? '')).map(([id, up]) => `<Upload><Key>${esc(up.key)}</Key><UploadId>${id}</UploadId><Initiated>${up.startedAt.toISOString()}</Initiated></Upload>`).join('') +
          `</ListMultipartUploadsResult>`);
      }
      return error(400, 'InvalidRequest');
    }

    if (q.has('uploads') && req.method === 'POST') {
      const id = crypto.randomUUID().replace(/-/g, '');
      uploads.set(id, { key, parts: new Map(), startedAt: now() });
      return xml(`<InitiateMultipartUploadResult><Key>${esc(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    const uploadId = q.get('uploadId');
    if (uploadId) {
      const up = uploads.get(uploadId);
      if (!up || up.key !== key) return error(404, 'NoSuchUpload');
      if (req.method === 'PUT') {
        const n = Number(q.get('partNumber'));
        if (!Number.isInteger(n) || n < 1 || n > 10000) return error(400, 'InvalidArgument');
        up.parts.set(n, body);
        return new Response(null, { status: 200, headers: { etag: md5(body) } });
      }
      if (req.method === 'GET') {
        const parts = [...up.parts].sort((a, b) => a[0] - b[0]);
        return xml(`<ListPartsResult><IsTruncated>false</IsTruncated>` +
          parts.map(([n, b]) => `<Part><PartNumber>${n}</PartNumber><ETag>${esc(md5(b))}</ETag><Size>${b.byteLength}</Size></Part>`).join('') +
          `</ListPartsResult>`);
      }
      if (req.method === 'DELETE') { uploads.delete(uploadId); return new Response(null, { status: 204 }); }
      if (req.method === 'POST') {
        const text = new TextDecoder().decode(body);
        const listed = [...text.matchAll(/<Part><PartNumber>(\d+)<\/PartNumber><ETag>([^<]*)<\/ETag><\/Part>/g)].map((m) => ({ n: Number(m[1]), etag: unesc(m[2]) }));
        if (listed.length === 0) return error(400, 'MalformedXML');
        const chunks: Uint8Array[] = [];
        for (let i = 0; i < listed.length; i++) {
          const p = up.parts.get(listed[i].n);
          if (!p || md5(p) !== listed[i].etag) return error(400, 'InvalidPart');
          if (i > 0 && listed[i].n <= listed[i - 1].n) return error(400, 'InvalidPartOrder');
          if (i < listed.length - 1 && p.byteLength < MIN_PART) return error(400, 'EntityTooSmall');
          chunks.push(p);
        }
        const out = new Uint8Array(chunks.reduce((s, c) => s + c.byteLength, 0));
        let off = 0;
        for (const c of chunks) { out.set(c, off); off += c.byteLength; }
        objects.set(key, out);
        uploads.delete(uploadId);
        return xml(`<CompleteMultipartUploadResult><Key>${esc(key)}</Key></CompleteMultipartUploadResult>`);
      }
      return error(405, 'MethodNotAllowed');
    }

    if (req.method === 'PUT') {
      objects.set(key, body);
      return new Response(null, { status: 200, headers: { etag: md5(body) } });
    }
    if (req.method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
    const obj = objects.get(key);
    if (req.method === 'HEAD') {
      return obj ? new Response(null, { status: 200, headers: { 'content-length': String(obj.byteLength) } }) : new Response(null, { status: 404 });
    }
    if (req.method === 'GET') {
      if (!obj) return error(404, 'NoSuchKey');
      const range = req.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/);
      if (range) {
        const start = Number(range[1]);
        const end = Math.min(range[2] ? Number(range[2]) : obj.byteLength - 1, obj.byteLength - 1);
        if (start > end) return error(416, 'InvalidRange');
        return new Response(obj.slice(start, end + 1), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${obj.byteLength}` } });
      }
      return new Response(obj);
    }
    return error(405, 'MethodNotAllowed');
  }

  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handle, maxRequestBodySize: 64 * 1024 * 1024 });
  return {
    endpoint: `http://127.0.0.1:${server.port}`,
    objects,
    uploads,
    requests,
    failNext(n, status = 500) { failing = n; failStatus = status; },
    stop() { server.stop(true); },
  };
}
