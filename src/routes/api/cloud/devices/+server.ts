import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { cloudConfig } from '$lib/server/cloud/config';

/**
 * GET → { devices: [{ id, kind, name, createdAt, lastSeenAt, thisMac }] }: the
 * cloud's devices, with this Mac marked. DELETE ?id= → removes a phone (signs
 * it out); this Mac or another Mac can't be removed from here. 409 with no
 * cloud, 502 when it can't be reached, the cloud's own status otherwise.
 * Never includes the token.
 */

interface CloudDevice { id: string; kind: 'desktop' | 'phone'; name: string; createdAt: string; lastSeenAt: string | null }

async function cloudCall(config: { url: string; token: string }, method: string, path: string): Promise<{ status: number; data: any } | null> {
  try {
    const res = await fetch(`${config.url}/api/cloud/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch {
    return null;
  }
}

const unreachable = () => json({ error: 'unreachable' }, { status: 502 });
const passOn = (r: { status: number; data: any }) =>
  json({ error: typeof r.data?.error === 'string' ? r.data.error : 'failed' }, { status: r.status >= 400 ? r.status : 502 });

async function devices(config: { url: string; token: string }) {
  const [list, status] = await Promise.all([cloudCall(config, 'GET', '/devices'), cloudCall(config, 'GET', '/status')]);
  if (!list) return { error: unreachable() };
  if (list.status !== 200 || !Array.isArray(list.data?.devices)) return { error: passOn(list) };
  const me = typeof status?.data?.deviceId === 'string' ? status.data.deviceId : null;
  return {
    devices: (list.data.devices as CloudDevice[]).map((d) => ({
      id: d.id, kind: d.kind, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, thisMac: d.id === me,
    })),
  };
}

export const GET: RequestHandler = async () => {
  const config = cloudConfig();
  if (!config) return json({ error: 'not_connected' }, { status: 409 });
  const r = await devices(config);
  return r.error ?? json({ devices: r.devices });
};

export const DELETE: RequestHandler = async ({ url }) => {
  const config = cloudConfig();
  if (!config) return json({ error: 'not_connected' }, { status: 409 });
  const id = url.searchParams.get('id');
  if (!id) return json({ error: 'id required' }, { status: 400 });
  // Only phones: removing a Mac here would sign this one out of its own cloud.
  const r = await devices(config);
  if (r.error) return r.error;
  const device = r.devices.find((d) => d.id === id);
  if (!device) return json({ error: 'not found' }, { status: 404 });
  if (device.kind !== 'phone') return json({ error: 'only phones can be removed here' }, { status: 403 });
  const del = await cloudCall(config, 'DELETE', `/devices/${encodeURIComponent(id)}`);
  if (!del) return unreachable();
  if (del.status !== 200) return passOn(del);
  return json({ ok: true });
};
