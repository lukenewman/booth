// Finding sticks: only removable or external FAT/exFAT drives, recognised by
// the record Booth keeps on them rather than their name.
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const fake = mkdtempSync(join(tmpdir(), 'booth-volumes-'));
process.env.BOOTH_FAKE_VOLUMES = fake;
const { parseDiskutilInfo, listVolumes } = await import('../src/lib/server/stick/volumes');

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const plist = (o: Record<string, string | number | boolean>) =>
	`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${Object.entries(o)
		.map(([k, v]) => `<key>${k}</key>${typeof v === 'boolean' ? `<${v}/>` : typeof v === 'number' ? `<integer>${v}</integer>` : `<string>${v}</string>`}`)
		.join('')}</dict></plist>`;
const usb = { BusProtocol: 'USB', Ejectable: true, Internal: false, Removable: true, RemovableMedia: true, RemovableMediaOrExternalDevice: true, TotalSize: 32e9, FreeSpace: 20e9 };

const fat = parseDiskutilInfo(plist({ ...usb, FilesystemType: 'msdos', VolumeName: 'GIGSTICK', VolumeUUID: 'AAAA-1', MountPoint: '/Volumes/GIGSTICK' }), '/Volumes/GIGSTICK');
assert(fat?.fsType === 'msdos' && fat.uuid === 'AAAA-1' && fat.freeBytes === 20e9, 'FAT32 USB stick listed');
const ex = parseDiskutilInfo(plist({ ...usb, Removable: false, RemovableMedia: false, FilesystemType: 'exfat', VolumeName: 'BIG', VolumeUUID: 'BBBB-2', MountPoint: '/Volumes/BIG' }), '/Volumes/BIG');
assert(ex?.fsType === 'exfat', 'external exFAT drive listed');
const tm = parseDiskutilInfo(plist({ ...usb, FilesystemType: 'apfs', VolumeName: 'Time Machine', VolumeUUID: 'CCCC-3', MountPoint: '/Volumes/Time Machine' }), '/Volumes/Time Machine');
assert(tm === null, 'an APFS backup disk is not a stick');
const internal = parseDiskutilInfo(plist({ BusProtocol: 'Apple Fabric', Ejectable: false, Internal: true, Removable: false, RemovableMedia: false, RemovableMediaOrExternalDevice: false, FilesystemType: 'msdos', VolumeName: 'EFI', VolumeUUID: 'DDDD-4', MountPoint: '/Volumes/EFI', TotalSize: 1, FreeSpace: 1 }), '/Volumes/EFI');
assert(internal === null, 'an internal FAT partition is not a stick');
assert(parseDiskutilInfo('not a plist', '/x') === null, 'garbage is not a stick');

mkdirSync(join(fake, 'GIG/PIONEER/booth'), { recursive: true });
writeFileSync(join(fake, 'GIG/PIONEER/booth/stick.json'), JSON.stringify({ version: 1, stickId: 'stick-9', writtenAt: '', pdbSha1: null, nextTrackId: 1, tracks: [], artwork: [] }));
mkdirSync(join(fake, 'GIG/PIONEER/rekordbox'), { recursive: true });
writeFileSync(join(fake, 'GIG/PIONEER/rekordbox/export.pdb'), 'x');
mkdirSync(join(fake, 'EMPTY'));
const vols = await listVolumes();
const gig = vols.find((v) => v.name === 'GIG');
assert(vols.length === 2 && gig?.stickId === 'stick-9' && !gig.hasRekordboxExport, "fake volumes listed, the known one by its record (its export is Booth's)");
mkdirSync(join(fake, 'EMPTY/PIONEER/rekordbox'), { recursive: true });
writeFileSync(join(fake, 'EMPTY/PIONEER/rekordbox/export.pdb'), 'x');
await Bun.sleep(3100);
assert((await listVolumes()).find((v) => v.name === 'EMPTY')?.hasRekordboxExport === true, 'an export with no Booth record is rekordbox\'s');
rmSync(join(fake, 'EMPTY/PIONEER'), { recursive: true });
renameSync(join(fake, 'GIG'), join(fake, 'RENAMED'));
await Bun.sleep(3100); // past the cache
assert((await listVolumes()).find((v) => v.name === 'RENAMED')?.stickId === 'stick-9', 'a renamed stick is still recognised');
if (failures) process.exit(1);
