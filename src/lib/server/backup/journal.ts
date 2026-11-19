import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'fs';
import { dirname } from 'path';

/**
 * Append-only journal of star / vet events.
 *
 * Why a log rather than a dump of current state: a backup that mirrors the
 * present cannot protect you from deletion — it faithfully mirrors the
 * deletion too. On 2026-08-26 a cleanup script cleared 29 real stars in about
 * ten seconds; any "export current annotations" job would have overwritten its
 * own good copy well inside that window. Only history lets you rewind.
 *
 * Each event also carries the artist / title / album it referred to, so the log
 * can be replayed against a database whose ULIDs have changed — a moved file
 * re-keys on its path and gets a new track row (see `pruneSource` in collate).
 */

export interface AnnotationEvent {
  /** When the mutation happened (ISO8601). Also the rewind axis. */
  at: string;
  kind: 'track' | 'release' | 'style';
  /** Entity ULID — exact replay onto the same database. For `style` events, the style name. */
  id: string;
  action: 'star' | 'unstar' | 'vet' | 'unvet' | 'note' | 'bpm' | 'tags' | 'color' | 'cover';
  /**
   * The resulting value: an ISO8601 timestamp for star/vet, the note text
   * itself for `note`, or the tempo as a decimal string for `bpm`. Null when
   * the annotation was cleared. `tags`: JSON `{ genres, styles }` of a
   * release's manual override. `color`: a style's pinned palette slot.
   */
  value: string | null;
  /** Name keys — replay onto a rebuilt database, where ULIDs won't match. */
  artist: string;
  title: string;
  album: string | null;
  /**
   * Where the edit was made: 'desktop', 'phone', 'web', later a device name.
   * Absent on entries written before Booth Cloud, which were all desktop.
   */
  origin?: string;
}

/** When and where an entry's edit happened, when the caller knows better than "now, here". */
export interface JournalMeta {
  at?: string;
  origin?: string;
}

export interface ReplayResult {
  /** trackId -> starred_at */
  stars: Map<string, string>;
  /** releaseId -> vetted_at */
  vetted: Map<string, string>;
  /** trackId -> note text */
  notes: Map<string, string>;
  /** trackId -> tapped BPM */
  bpms: Map<string, number>;
  /** releaseId -> JSON `{ genres, styles }`, or null when the override was cleared. */
  tags: Map<string, string | null>;
  /** style name -> pinned palette slot. */
  colors: Map<string, number>;
  /** releaseId -> hand-set cover URL, or null when cleared. */
  covers: Map<string, string | null>;
  /** "artist title" -> starred_at, for matching against a rebuilt database. */
  byName: Map<string, string>;
}

export function nameKey(artist: string, title: string): string {
  return `${artist} ${title}`;
}

/**
 * Fold the log into the state it describes, optionally as of a moment.
 *
 * `asOf` is the recovery path: replay everything up to just before an accident
 * and you have the state to restore. Later events win — this is a record of
 * what happened, not a merge.
 */
export function replayEvents(events: AnnotationEvent[], asOf?: string): ReplayResult {
  const stars = new Map<string, string>();
  const vetted = new Map<string, string>();
  const notes = new Map<string, string>();
  const bpms = new Map<string, number>();
  const byName = new Map<string, string>();
  const tags = new Map<string, string | null>();
  const colors = new Map<string, number>();
  const covers = new Map<string, string | null>();

  for (const e of events) {
    if (asOf && e.at > asOf) continue;
    switch (e.action) {
      case 'star':
        if (e.value) {
          stars.set(e.id, e.value);
          byName.set(nameKey(e.artist, e.title), e.value);
        }
        break;
      case 'unstar':
        stars.delete(e.id);
        byName.delete(nameKey(e.artist, e.title));
        break;
      case 'vet':
        if (e.value) vetted.set(e.id, e.value);
        break;
      case 'unvet':
        vetted.delete(e.id);
        break;
      case 'note':
        // A cleared note is recorded as a `note` event with a null value, not
        // a separate action — the log should read as "the note became X",
        // where X can be nothing.
        if (e.value) notes.set(e.id, e.value);
        else notes.delete(e.id);
        break;
      case 'bpm': {
        // Same shape as `note`: a cleared tempo is a `bpm` event with no value.
        const n = e.value == null ? NaN : Number(e.value);
        if (Number.isFinite(n)) bpms.set(e.id, n);
        else bpms.delete(e.id);
        break;
      }
      case 'tags':
        // Nulls are kept: a cleared override must restore as cleared.
        tags.set(e.id, e.value);
        break;
      case 'cover':
        covers.set(e.id, e.value);
        break;
      case 'color': {
        const slot = e.value == null ? NaN : Number(e.value);
        if (Number.isInteger(slot)) colors.set(e.id, slot);
        else colors.delete(e.id);
        break;
      }
    }
  }

  return { stars, vetted, notes, bpms, tags, colors, covers, byName };
}

/** Append one event. Creates the directory and file on first write. */
export function appendEvent(logPath: string, event: AnnotationEvent): void {
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, JSON.stringify(event) + '\n', 'utf8');
}

/**
 * Read the journal, skipping unparseable lines.
 *
 * Lenient on purpose: this file is the recovery artifact. A truncated final
 * line from a hard kill must not make the preceding months unreadable.
 */
export function readEvents(logPath: string): AnnotationEvent[] {
  if (!existsSync(logPath)) return [];
  const out: AnnotationEvent[] = [];
  for (const line of readFileSync(logPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as AnnotationEvent;
      if (parsed && typeof parsed.id === 'string' && typeof parsed.action === 'string') {
        out.push(parsed);
      }
    } catch {
      // skip
    }
  }
  return out;
}
