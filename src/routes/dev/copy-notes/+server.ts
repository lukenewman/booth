// The gallery's copy-review notes (BOO-214): kept in ~/.booth-copy-notes.json, outside the repo,
// so a review never gets committed. Delete the file when the edits have been made. Dev only.
import { dev } from '$app/environment';
import { error, json } from '@sveltejs/kit';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const FILE = join(homedir(), '.booth-copy-notes.json');

export function GET() {
  if (!dev) error(404, 'Not found');
  const notes = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : [];
  return json({ file: FILE.replace(homedir(), '~'), notes });
}

export async function PUT({ request }) {
  if (!dev) error(404, 'Not found');
  const notes = await request.json();
  if (!Array.isArray(notes)) error(400, 'Expected a list of notes');
  writeFileSync(FILE, JSON.stringify(notes, null, 2) + '\n');
  return json({ ok: true });
}
