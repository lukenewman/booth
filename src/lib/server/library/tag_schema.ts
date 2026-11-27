/**
 * What Booth fact goes into which tag field.
 *
 * Two carriers, chosen by whether anything else can read the field:
 *
 * - **Standard frames** for facts other software consumes — tempo and comment
 *   are what rekordbox reads, so an analysed BPM belongs in the tempo field and
 *   a note in the comment, not in a Booth-private field nothing will look at.
 * - **`BOOTH_*` custom fields** for everything standard tags cannot express:
 *   acquisition date, its provenance, vetted-ness, the fingerprint, Discogs
 *   linkage, rip origin.
 *
 * A star is carried in *both*. The standard rating is what makes it visible in
 * rekordbox; the Booth field is what survives a rebuild, and is the only carrier
 * on M4A, where the rating does not write at all.
 */

/** Custom field names. Containers spell the prefix differently; the reader strips it. */
export const BOOTH_KEYS = {
  dateAdded: 'BOOTH_DATE_ADDED',
  dateAddedReported: 'BOOTH_DATE_ADDED_REPORTED',
  dateAddedOrigin: 'BOOTH_DATE_ADDED_ORIGIN',
  starred: 'BOOTH_STARRED',
  vetted: 'BOOTH_VETTED',
  fingerprint: 'BOOTH_FINGERPRINT',
  discogsReleaseId: 'BOOTH_DISCOGS_RELEASE_ID',
  origin: 'BOOTH_ORIGIN',
  releaseKey: 'BOOTH_RELEASE_KEY',
  originalComment: 'BOOTH_ORIGINAL_COMMENT',
  deck: 'BOOTH_DECK',
} as const;

/**
 * POPM byte values by star count, from taglib-wasm's own table.
 *
 * Copied deliberately rather than imported: the library ships a `RatingUtils.toPopm()`
 * helper that returns 255 for one star and 0 for two through five. The table is
 * right and the helper is not, so the table is what Booth uses.
 */
export const POPM_STAR_VALUES = [0, 1, 64, 128, 196, 255] as const;

/** The names Booth shows, written into a taken-over copy's standard tags so the copy says what Booth says. */
export interface TrackNames {
  title: string;
  artist: string;
  album?: string;
  albumArtist?: string;
  year?: number;
  trackNumber?: number;
}

export interface BoothTrackFacts {
  /** Standard name tags. Absent: the file's own names are left as they are. */
  names?: TrackNames;
  /** Effective acquisition date — recovered where the overlay supplied one. */
  dateAdded?: string;
  /** What Music.app reported, kept so a grafted date stays distinguishable. */
  dateAddedReported?: string;
  /** 'recovered' | 'reported'. */
  dateAddedOrigin?: string;
  starred?: boolean;
  /** Free-text note. Goes to the standard comment field, which rekordbox displays. */
  note?: string;
  /** Release-level flag, denormalised onto each of the release's tracks. */
  vetted?: boolean;
  /** Analysed tempo. Goes to the standard tempo field. */
  bpm?: number;
  fingerprint?: string;
  discogsReleaseId?: string;
  /** 'vinyl' for rips written by the recording feature. */
  origin?: string;
  /** The release's local external id, so a rename never changes which release a copy belongs to. */
  releaseKey?: string;
  /** The comment to write when there's no note: the original file's own (a Bandcamp URL, say). */
  restoreComment?: string;
  /** A file Booth filed itself (the drop folder): its own comment on arrival, kept for when a note is cleared. */
  originalComment?: string;
  /** The grid edit and Booth's cues, as `encodeDeckTag` writes them. Booth-private: no other app reads cues from tags in this form. */
  deck?: string;
}

export interface TagWrite {
  names?: TrackNames;
  comment?: string;
  bpm?: number;
  /** 0..5; undefined means "write no rating", which is not the same as zero stars. */
  ratingStars?: number;
  custom: Record<string, string>;
  /** Property keys to delete: a flag turned off, a note cleared with nothing to restore. */
  remove: string[];
}

export function toTagWrite(facts: BoothTrackFacts): TagWrite {
  const custom: Record<string, string> = {};
  const put = (key: string, value: string | undefined) => {
    if (value !== undefined && value !== '') custom[key] = value;
  };

  put(BOOTH_KEYS.dateAdded, facts.dateAdded);
  put(BOOTH_KEYS.dateAddedReported, facts.dateAddedReported);
  put(BOOTH_KEYS.dateAddedOrigin, facts.dateAddedOrigin);
  put(BOOTH_KEYS.fingerprint, facts.fingerprint);
  put(BOOTH_KEYS.discogsReleaseId, facts.discogsReleaseId);
  put(BOOTH_KEYS.origin, facts.origin);
  put(BOOTH_KEYS.releaseKey, facts.releaseKey);
  put(BOOTH_KEYS.originalComment, facts.originalComment);
  put(BOOTH_KEYS.deck, facts.deck);
  // A flag is written when true and removed when false, so a copy never
  // claims a star that was taken away. Left out entirely, it isn't touched.
  const remove: string[] = [];
  if (facts.starred) put(BOOTH_KEYS.starred, '1'); else if (facts.starred === false) remove.push(BOOTH_KEYS.starred);
  if (facts.vetted) put(BOOTH_KEYS.vetted, '1'); else if (facts.vetted === false) remove.push(BOOTH_KEYS.vetted);
  // A write that states the star states everything Booth knows (an edit, the
  // startup check): a field Booth no longer knows comes off the file, or the
  // check would find it out of date at every start and never fix it.
  if (facts.starred !== undefined) {
    const known: [string, string | undefined][] = [
      [BOOTH_KEYS.dateAdded, facts.dateAdded], [BOOTH_KEYS.dateAddedReported, facts.dateAddedReported],
      [BOOTH_KEYS.dateAddedOrigin, facts.dateAddedOrigin], [BOOTH_KEYS.discogsReleaseId, facts.discogsReleaseId],
      [BOOTH_KEYS.origin, facts.origin], [BOOTH_KEYS.deck, facts.deck],
    ];
    for (const [key, value] of known) if (!value) remove.push(key);
  }

  const write: TagWrite = { custom, remove };
  if (facts.names) write.names = facts.names;
  const comment = facts.note || facts.restoreComment;
  if (comment) write.comment = comment;
  // Saying anything about the star means the note is Booth's to say too: a
  // cleared note with nothing to restore leaves no comment behind.
  else if (facts.starred !== undefined) remove.push('COMMENT');
  // The tempo field holds whole numbers; a fractional tempo (rekordbox's) would be cut, not rounded.
  if (facts.bpm !== undefined) write.bpm = Math.round(facts.bpm);
  if (facts.starred !== undefined) write.ratingStars = facts.starred ? 5 : 0;
  return write;
}
