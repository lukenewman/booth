import { validateRule } from '$lib/smartRule';
import { DECISION_SETTLES, type EditBody } from './types';

/**
 * Checks an edit body that arrived from another device before it is logged or
 * applied. The desktop routes build bodies themselves; the cloud and the
 * desktop's sync client receive them over the network, where a body can be
 * any JSON at all. Every field is checked for type, and unknown fields are
 * refused, so a malformed edit can't be stored and replayed forever.
 *
 * Only ever add kinds or loosen fields here. The Mac stops its pull before an
 * edit it can't validate, so tightening a check would wedge it on an entry
 * logged under the old rules that it hasn't pulled yet (made while the Mac was
 * away, or ran an older Booth). See docs/CONTEXT.md, Booth Cloud.
 */

type Check = (v: unknown) => boolean;
const str: Check = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200;
const text: Check = (v) => typeof v === 'string' && v.length <= 5000;
const bool: Check = (v) => typeof v === 'boolean';
const nullable = (c: Check): Check => (v) => v === null || c(v);
const int = (min: number): Check => (v) => typeof v === 'number' && Number.isInteger(v) && v >= min;
const num: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const strList: Check = (v) => Array.isArray(v) && v.length <= 5000 && v.every(str);
const tags: Check = (v) =>
  v === null ||
  (typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).sort().join() === 'genres,styles' &&
    strList((v as { genres: unknown }).genres) &&
    strList((v as { styles: unknown }).styles));
const RULE_KEYS = ['genres', 'styles', 'starred', 'added'];
const rule: Check = (v) =>
  typeof v === 'object' && v !== null && Object.keys(v).every((k) => RULE_KEYS.includes(k)) && validateRule(v) !== null;
const oneOf = (values: readonly string[]): Check => (v) => typeof v === 'string' && values.includes(v);

const SHAPES: Record<EditBody['type'], Record<string, Check>> = {
  'track.star': { trackId: str, starred: bool },
  'track.note': { trackId: str, note: nullable(text) },
  'track.bpm': { trackId: str, bpm: nullable(num) },
  'release.vet': { releaseId: str, vetted: bool },
  'release.tags': { releaseId: str, tags },
  'style.color': { style: str, slot: int(0) },
  'playlist.create': { playlistId: str, unsortedId: str, name: text, targetMinutes: nullable(int(1)), rule: nullable(rule) },
  'playlist.rename': { playlistId: str, name: text },
  'playlist.delete': { playlistId: str },
  'playlist.target': { playlistId: str, minutes: nullable(int(1)) },
  'playlist.vinylOnly': { playlistId: str, on: bool },
  'playlist.rule': { playlistId: str, rule },
  'section.add': { playlistId: str, sectionId: str, name: text },
  'section.rename': { playlistId: str, sectionId: str, name: text },
  'section.delete': { playlistId: str, sectionId: str },
  'section.order': { playlistId: str, sectionIds: strList },
  'entry.add': { playlistId: str, entryId: str, trackId: str, sectionId: nullable(str) },
  'entry.remove': { playlistId: str, entryId: str },
  'entry.move': { playlistId: str, entryId: str, sectionId: str, index: int(0) },
  'entry.order': { playlistId: str, trackIds: strList },
  'crate.add': { playlistId: str, releaseId: str },
  'crate.remove': { playlistId: str, releaseId: str },
  'finding.settle': { findingId: str, action: oneOf(DECISION_SETTLES) },
  'discogs.changed': { discogsReleaseId: int(1), change: oneOf(['add', 'remove']) },
  'playlist.folder': { playlistId: str, folderId: nullable(str) },
  'entry.addMissing': { playlistId: str, entryId: str, artist: text, title: text, album: nullable(text), position: nullable(text) },
  'folder.create': { folderId: str, name: text, parentId: nullable(str) },
  'folder.rename': { folderId: str, name: text },
  'folder.move': { folderId: str, parentId: nullable(str) },
  'folder.delete': { folderId: str },
};

export function validateEditBody(raw: unknown): { ok: true; body: EditBody } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'edit body must be an object' };
  const o = raw as Record<string, unknown>;
  const type = o.type;
  if (typeof type !== 'string' || !Object.hasOwn(SHAPES, type)) return { ok: false, error: 'unknown edit type' };
  const shape = SHAPES[type as EditBody['type']];
  for (const key of Object.keys(o)) {
    if (key !== 'type' && !Object.hasOwn(shape, key)) return { ok: false, error: `unexpected field: ${key}` };
  }
  for (const [key, check] of Object.entries(shape)) {
    if (!Object.hasOwn(o, key) || !check(o[key])) return { ok: false, error: `invalid field: ${key}` };
  }
  return { ok: true, body: o as unknown as EditBody };
}
