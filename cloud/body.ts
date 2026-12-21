export const TOO_LARGE = Symbol('too large');
export type Body = Uint8Array | typeof TOO_LARGE;

/** The request body, or TOO_LARGE past `max` bytes (by its declared length or as it streams in). */
export async function readCapped(req: Request, max: number): Promise<Body> {
  const declared = req.headers.get('content-length');
  const length = declared === null ? NaN : Number(declared);
  if (Number.isFinite(length) && length > max) return TOO_LARGE;
  if (!req.body) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return TOO_LARGE;
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
