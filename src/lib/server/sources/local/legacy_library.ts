import { join } from 'node:path';
import { hasAudioFiles } from './ingest';

/** Where drops were filed before the default moved to ~/Music/Booth/Library, when no Booth folder had been saved. */
export const legacyLibraryRoot = (dataDir: string) => join(dataDir, 'library');

export interface AdoptDeps {
  dataDir: string;
  /** The Booth folder saved in settings, if any (and a test build's suggestion counts as one). */
  saved: string | undefined;
  /** Where Booth’s folder lands when nothing is saved. */
  defaultRoot: string;
  /** Save it as the Booth folder (settings file and running process). */
  save: (path: string) => void;
  log?: (line: string) => void;
}

/**
 * An install that never chose a Booth folder filed its drops into
 * `<data folder>/library`. The default has since moved, so the next sync would
 * scan the new place, find none of those files, and prune the tracks (stars and
 * notes with them). Saving the old place as the Booth folder keeps them.
 *
 * Does nothing when a folder is saved, when the old place holds no audio, or
 * when the new default already holds audio too (two places with files is a
 * choice for the person, not a guess). Returns the folder it saved, or null.
 */
export function adoptLegacyLibrary(deps: AdoptDeps): string | null {
  if (deps.saved?.trim()) return null;
  const legacy = legacyLibraryRoot(deps.dataDir);
  if (legacy === deps.defaultRoot || !hasAudioFiles(legacy)) return null;
  if (hasAudioFiles(deps.defaultRoot)) {
    deps.log?.(`[library] audio files in both ${legacy} and ${deps.defaultRoot}; leaving the Booth folder as it is`);
    return null;
  }
  deps.save(legacy);
  deps.log?.(`[library] no Booth folder was saved but ${legacy} holds your files; keeping it as the Booth folder`);
  return legacy;
}
