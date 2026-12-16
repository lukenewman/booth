// Copy-review notes made in the dev galleries (BOO-214). They live in a file outside the
// repo (see the dev copy-notes endpoint) and attach to wording, not to a place on the page.

export interface CopyNote {
  id: string;
  /** Shown on the marker and in the margin: one more than the highest so far. */
  n: number;
  /** The wording's key (see galleryText), so the note follows it into every state that shows it. */
  key: string;
  /** The wording as it read when the note was made. */
  text: string;
  /** The card it sits in ("Sources", "Backups"…), or "Page". */
  card: string;
  /** The gallery it was made in; missing means 'settings', the first one. */
  gallery?: string;
  /** The state it was made in. */
  state: string;
  suggestion: string;
  comment: string;
  done: boolean;
  /**
   * The wording written into the code, one entry per piece of text, set by whoever ticks the note
   * applied. With the suggestion and the old wording, it stops being highlighted as new.
   */
  applied?: string[];
  createdAt: string;
}

/** The copy-pass ticket each card's notes belong to (BOO-199). */
export const CARD_TICKET: Record<string, string> = {
  Sources: 'BOO-200',
  'Needs attention': 'BOO-201',
  Backups: 'BOO-202',
  Analysis: 'BOO-203',
  Storage: 'BOO-204',
  Page: 'BOO-205',
};

/** What a frame needs to draw a note's marker. */
export interface NoteMarker { key: string; n: number; done: boolean }

export const galleryOf = (n: Pick<CopyNote, 'gallery'>): string => n.gallery ?? 'settings';
