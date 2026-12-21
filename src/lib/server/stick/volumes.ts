/**
 * USB drives a player could read: removable or external, FAT32 or exFAT.
 * Found through `diskutil info -plist` for each mounted volume. A drive Booth
 * synced before is recognised by the record on it, whatever it's called now.
 * BOOTH_FAKE_VOLUMES=<dir> treats each folder in it as a plugged-in exFAT
 * drive, for tests and screenshots without real hardware.
 */
import { existsSync, readdirSync, statSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import * as plist from 'plist';
import { readRecord } from './record';

export interface Volume {
	mountPoint: string;
	name: string;
	uuid: string;
	fsType: 'msdos' | 'exfat';
	totalBytes: number;
	freeBytes: number;
	stickId: string | null;
	hasRekordboxExport: boolean;
}

type Info = Record<string, unknown>;

export function parseDiskutilInfo(xml: string, mountPoint: string): Omit<Volume, 'stickId' | 'hasRekordboxExport'> | null {
	let info: Info;
	try {
		info = plist.parse(xml) as Info;
	} catch {
		return null;
	}
	if (!info || typeof info !== 'object') return null;
	const fs = info.FilesystemType;
	if (fs !== 'msdos' && fs !== 'exfat') return null;
	const external = info.Internal === false || info.Removable === true || info.RemovableMedia === true || info.Ejectable === true || info.RemovableMediaOrExternalDevice === true;
	if (!external || info.Internal === true) return null;
	return {
		mountPoint,
		name: String(info.VolumeName ?? mountPoint.split('/').pop()),
		uuid: String(info.VolumeUUID ?? info.DiskUUID ?? mountPoint),
		fsType: fs,
		totalBytes: Number(info.TotalSize ?? 0),
		freeBytes: Number(info.FreeSpace ?? info.APFSContainerFree ?? 0),
	};
}

const withStickFacts = (v: Omit<Volume, 'stickId' | 'hasRekordboxExport'>): Volume => {
	const stickId = readRecord(v.mountPoint)?.stickId ?? null;
	// An export Booth wrote (it left its record) isn't rekordbox's.
	return { ...v, stickId, hasRekordboxExport: !stickId && existsSync(join(v.mountPoint, 'PIONEER/rekordbox/export.pdb')) };
};

let cache: { at: number; volumes: Volume[] } | null = null;
let listing: Promise<Volume[]> | null = null;

/** After Booth writes a record to a drive, so the next listing sees it. */
export function forgetVolumeCache(): void {
	cache = null;
	listing = null;
}

/**
 * Asks diskutil without blocking. Not `Bun.spawnSync`: Bun 1.2.21 runs other
 * requests while it waits, inside the one that called it, which failed this
 * polled route with "undefined is not an object (evaluating 'get')" and then
 * took the whole server down.
 */
export async function listVolumes(): Promise<Volume[]> {
	if (cache && Date.now() - cache.at < 3000) return cache.volumes;
	if (listing) return listing;
	const mine = (async () => (process.env.BOOTH_FAKE_VOLUMES ? fakeVolumes(process.env.BOOTH_FAKE_VOLUMES) : realVolumes()))();
	listing = mine;
	try {
		const volumes = await mine;
		// A listing forgotten while it ran may predate the record just written.
		if (listing === mine) cache = { at: Date.now(), volumes };
		return volumes;
	} finally {
		if (listing === mine) listing = null;
	}
}

async function realVolumes(): Promise<Volume[]> {
	if (process.platform !== 'darwin') return [];
	const out: Volume[] = [];
	let names: string[] = [];
	try {
		names = readdirSync('/Volumes');
	} catch {
		return [];
	}
	for (const name of names) {
		const mountPoint = join('/Volumes', name);
		const p = Bun.spawn(['diskutil', 'info', '-plist', mountPoint], { stdout: 'pipe', stderr: 'ignore', timeout: 5000 });
		const [xml, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
		if (code !== 0) continue;
		const v = parseDiskutilInfo(xml, mountPoint);
		if (v) out.push(withStickFacts(v));
	}
	return out;
}

function fakeVolumes(dir: string): Volume[] {
	let names: string[] = [];
	try {
		names = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory());
	} catch {
		return [];
	}
	return names.map((name) => {
		const mountPoint = join(dir, name);
		const s = statfsSync(mountPoint);
		return withStickFacts({ mountPoint, name, uuid: `fake-${name}`, fsType: 'exfat', totalBytes: Number(s.blocks) * Number(s.bsize), freeBytes: Number(s.bavail) * Number(s.bsize) });
	});
}
