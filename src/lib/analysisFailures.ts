/**
 * Why files couldn't be analyzed, in words for collectors (BOO-265). The server
 * sorts stored errors into these reasons (server/analysis/failures.ts).
 */
export type FailureReason = 'protected' | 'no-access' | 'no-ffmpeg' | 'too-big' | 'unsupported' | 'damaged' | 'other';

/** Reasons worth trying again by hand: access can be granted, and "other" may have been a one-off. The rest fail the same way until the file changes, which the queue notices on its own. */
export const RETRYABLE: FailureReason[] = ['no-access', 'other'];

export const FAILURE_TEXT: Record<FailureReason, { short: string; title: string; why: string }> = {
  protected: {
    short: 'copy-protected',
    title: 'Copy-protected',
    why: 'Apple Music downloads and older iTunes Store purchases are locked to the Music app. Booth can’t read them, and neither can a CDJ.',
  },
  'no-access': {
    short: 'macOS won’t let Booth read them',
    title: 'macOS won’t let Booth read them',
    why: 'Allow Booth in System Settings → Privacy & Security → Files & Folders, then try again.',
  },
  'no-ffmpeg': {
    short: 'ffmpeg was missing',
    title: 'Booth couldn’t find ffmpeg',
    why: 'Booth tries these again on its own once ffmpeg is back.',
  },
  unsupported: {
    short: 'format Booth can’t read',
    title: 'A format Booth can’t read',
    why: 'Converting them to MP3, AAC, AIFF, WAV or FLAC gets them analyzed.',
  },
  damaged: {
    short: 'damaged or not audio',
    title: 'Damaged, or not really audio',
    why: 'The file is cut short or isn’t what its name says. Replacing it gets it analyzed.',
  },
  'too-big': {
    short: 'too long to analyze',
    title: 'Too long to analyze',
    why: 'Analysis ran out of memory on these. Usually long DJ mixes, which don’t have one beat grid anyway.',
  },
  other: {
    short: 'other problems',
    title: 'Something else went wrong',
    why: 'Hover a track to see what ffmpeg said.',
  },
};
