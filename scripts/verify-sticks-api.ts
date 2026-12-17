// The sticks API against a throwaway server started with BOOTH_FAKE_VOLUMES
// pointing at a folder holding two empty folders ("volumes"), and a scratch
// library copy. Never point this at a real library or a real stick.
//   bun scripts/verify-sticks-api.ts http://localhost:5197 <playlist name>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [base, playlistName] = process.argv.slice(2);
if (!base || !playlistName) {
	console.error('usage: bun scripts/verify-sticks-api.ts <base url> <playlist name>');
	process.exit(1);
}
let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const api = async (method: string, path: string, body?: unknown) => {
	const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
	return { status: r.status, json: (await r.json().catch(() => null)) as any };
};

const first = await api('GET', '/api/sticks');
assert(first.status === 200 && first.json.volumes.length === 2 && first.json.sticks.length === 0, `two new drives, no sticks yet (${JSON.stringify(first.json)?.slice(0, 200)})`);
const [vol, other] = first.json.volumes;
// An old playlist folder on the first drive, put there before set-up (fake drives only).
if (!vol.uuid.startsWith('fake-')) throw new Error('not a fake drive: start the server with BOOTH_FAKE_VOLUMES');
mkdirSync(join(vol.mountPoint, playlistName), { recursive: true });
writeFileSync(join(vol.mountPoint, playlistName, 'old.mp3'), '');
const seen = await api('GET', `/api/sticks/volumes/${encodeURIComponent(vol.uuid)}`);
assert(seen.status === 200 && seen.json.found?.folders.length === 1 && seen.json.found.folders[0].playlistId !== null, `the drive says which playlists it holds (${JSON.stringify(seen.json)})`);
assert((await api('GET', '/api/sticks/volumes/fake-nowhere')).status === 404, 'an unplugged drive is not found');
const made = await api('POST', '/api/sticks', { uuid: vol.uuid, name: 'Gig stick' });
assert(made.status === 200 && typeof made.json.id === 'string', 'set up a drive');
const id = made.json.id;
const listed = await api('GET', '/api/sticks');
assert(listed.json.sticks.length === 1 && listed.json.sticks[0].mounted?.uuid === vol.uuid && listed.json.volumes.length === 1, 'it is now a stick, plugged in');

const playlists = (await api('GET', '/api/playlists')).json;
const pl = (playlists.items ?? playlists).find((p: { name: string }) => p.name === playlistName);
assert(!!pl, `found playlist ${playlistName}`);
const fresh = await api('GET', `/api/sticks/${id}`);
assert(JSON.stringify(fresh.json.stick.selection) === JSON.stringify({ folderIds: [], playlistIds: [pl.id] }), 'the playlist already on the drive starts ticked');
assert(fresh.json.stick.clearFolders === false, 'clearing old folders starts off');
await api('PATCH', `/api/sticks/${id}`, { clearFolders: true });
assert((await api('GET', `/api/sticks/${id}`)).json.stick.clearFolders === true, 'and is remembered once on');
await api('PATCH', `/api/sticks/${id}`, { clearFolders: false });
await api('PATCH', `/api/sticks/${id}`, { selection: { folderIds: [], playlistIds: [pl.id] } });
const page = await api('GET', `/api/sticks/${id}`);
assert(page.json.preview?.add > 0 && page.json.behind === 1, `preview: ${page.json.preview?.add} to add, one playlist behind`);
assert(Array.isArray(page.json.library?.playlists) && page.json.stick.selection.playlistIds[0] === pl.id, 'page carries the library tree and the selection');

await api('POST', `/api/sticks/${id}/sync`, {});
let job = null;
for (let i = 0; i < 300; i++) {
	job = (await api('GET', `/api/sticks/${id}`)).json.job;
	if (job?.state === 'done' || job?.state === 'problem') break;
	await Bun.sleep(1000);
}
assert(job?.state === 'done', `sync finished (${JSON.stringify(job)?.slice(0, 200)})`);
assert((await api('GET', '/api/sticks')).json.sticks[0].behind === 0, 'not behind after the sync');
assert((await api('GET', `/api/sticks/${id}`)).json.preview.add === 0, 'nothing left to add');

await api('DELETE', `/api/playlists/${pl.id}`);
const after = await api('GET', `/api/sticks/${id}`);
assert(after.status === 200 && after.json.behind === 1, 'a deleted ticked playlist: still works, one behind');

const ign = await api('POST', `/api/sticks/volumes/${encodeURIComponent(other.uuid)}`, { ignore: true });
assert(ign.status === 200 && (await api('GET', '/api/sticks')).json.volumes.length === 0, '"not a DJ stick" hides the other drive');
assert((await api('POST', `/api/sticks/${id}/eject`)).json?.ok === true, 'eject (a no-op for a fake drive)');
const forgot = await api('DELETE', `/api/sticks/${id}`);
assert(forgot.status === 200 && (await api('GET', '/api/sticks')).json.sticks.length === 0, 'forget the stick');
if (failures) process.exit(1);
