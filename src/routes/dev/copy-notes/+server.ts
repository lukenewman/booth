// The galleries' copy-review notes (BOO-214): kept in ~/.booth-copy-notes.json, outside the repo,
// so a review never gets committed. Delete the file when the edits have been made. Dev only.
// One file holds every gallery's notes: each gallery reads and replaces only its own, and they
// share one run of numbers.
import { dev } from '$app/environment';
import { error, json } from '@sveltejs/kit';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { galleryOf, type CopyNote } from '$lib/dev/copyNotes';

const FILE = join(homedir(), '.booth-copy-notes.json');
const read = (): CopyNote[] => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : []);
const highest = (notes: CopyNote[]) => Math.max(0, ...notes.map((n) => n.n));

export function GET({ url }) {
  if (!dev) error(404, 'Not found');
  const gallery = url.searchParams.get('gallery') ?? 'settings';
  const all = read();
  return json({ file: FILE.replace(homedir(), '~'), notes: all.filter((n) => galleryOf(n) === gallery), highest: highest(all) });
}

export async function PUT({ request, url }) {
  if (!dev) error(404, 'Not found');
  const gallery = url.searchParams.get('gallery') ?? 'settings';
  const notes: CopyNote[] = await request.json();
  if (!Array.isArray(notes)) error(400, 'Expected a list of notes');
  const all = [...read().filter((n) => galleryOf(n) !== gallery), ...notes.map((n) => (gallery === 'settings' ? n : { ...n, gallery }))];
  writeFileSync(FILE, JSON.stringify(all, null, 2) + '\n');
  return json({ ok: true, highest: highest(all) });
}
