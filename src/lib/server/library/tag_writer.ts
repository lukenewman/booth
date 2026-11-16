/**
 * Writing Booth's facts into an audio file.
 *
 * Two passes over the buffer because the library needs both: `applyTags` handles
 * standard frames and custom fields but silently ignores a rating, while the
 * file API's `setRating` writes POPM correctly. Opening the buffer `applyTags`
 * returns chains them without a second round trip through disk.
 *
 * **The audio must not change.** The writer fingerprints the temp file against
 * its source and refuses to publish a mismatch — that assertion is what makes
 * the migration's pass over 50GB of irreplaceable files defensible. Writing to a
 * temp file and renaming means a crash mid-write leaves the original intact.
 */
import { rename, unlink } from 'node:fs/promises';
import { TagLib, applyTags } from 'taglib-wasm';
import { audioFingerprint } from './fingerprint';
import { POPM_STAR_VALUES, toTagWrite, type BoothTrackFacts } from './tag_schema';

export class TagWriteError extends Error {
  constructor(
    readonly filePath: string,
    detail: string,
  ) {
    super(`could not tag ${filePath}: ${detail}`);
    this.name = 'TagWriteError';
  }
}

let taglib: Awaited<ReturnType<typeof TagLib.initialize>> | null = null;
async function lib() {
  taglib ??= await TagLib.initialize();
  return taglib;
}

/**
 * Write `facts` into `sourcePath`, producing `destPath` (the source itself by
 * default). Returns the written file's audio fingerprint, which equals the
 * source's — that is the point.
 */
export async function writeTags(
  sourcePath: string,
  facts: BoothTrackFacts,
  destPath: string = sourcePath,
): Promise<string> {
  const before = await audioFingerprint(sourcePath).catch((e) => {
    throw new TagWriteError(sourcePath, e instanceof Error ? e.message : String(e));
  });

  const write = toTagWrite(facts);
  const tmpPath = `${destPath}.booth-tmp`;

  try {
    // Custom BOOTH_* keys sit alongside the standard ones in the same object;
    // the library routes unknown keys to TXXX / freeform atoms by container.
    const tagInput: Record<string, unknown> = { ...write.custom };
    if (write.comment !== undefined) tagInput.comment = write.comment;
    if (write.bpm !== undefined) tagInput.bpm = write.bpm;
    if (write.names) {
      const n = write.names;
      tagInput.title = n.title;
      tagInput.artist = n.artist;
      if (n.album) tagInput.album = n.album;
      if (n.albumArtist) tagInput.albumArtist = n.albumArtist;
      if (n.year) tagInput.year = n.year;
      if (n.trackNumber) tagInput.track = n.trackNumber;
    }

    // Copy first, and tag the copy. `applyTags` rewrites the file it is handed
    // as well as returning the tagged bytes, so handing it `sourcePath` edits
    // the original — even when the caller asked for a separate destination.
    // That silently broke the guarantee this whole design rests on: the
    // migration writes a tagged copy into Booth's tree and must leave the
    // irreplaceable original untouched, so that a bad write is a copy to throw
    // away rather than damage. Writing in place still works: source and dest
    // being equal just means the temp file is renamed back over it.
    await Bun.write(tmpPath, Bun.file(sourcePath));
    // applyTags drops a rating it wasn't given. A write that says nothing
    // about the star (the drop folder's) keeps the file's own.
    let keptRatings: { rating: number }[] | undefined;
    if (write.ratingStars === undefined) {
      const src = await (await lib()).open(new Uint8Array(await Bun.file(sourcePath).arrayBuffer()));
      try { keptRatings = src.getRatings(); } finally { src.dispose(); }
    }
    const tagged = await applyTags(tmpPath, tagInput as Parameters<typeof applyTags>[1]);

    let bytes = new Uint8Array(tagged);
    if (write.ratingStars !== undefined || write.remove.length || keptRatings?.length) {
      const file = await (await lib()).open(bytes);
      try {
        // applyTags only adds: a flag turned off or a cleared comment has to be removed.
        for (const key of write.remove) file.removeProperty(key);
        // POPM_STAR_VALUES, not the library's toPopm(), which returns 255 for one
        // star and 0 for the rest.
        if (write.ratingStars !== undefined) file.setRating(POPM_STAR_VALUES[write.ratingStars]);
        // Read back as 0–1, written as the raw 0–255 byte.
        else if (keptRatings?.length) file.setRating(Math.round(keptRatings[0].rating * 255));
        file.save();
        bytes = new Uint8Array(file.getFileBuffer());
      } finally {
        file.dispose();
      }
    }

    await Bun.write(tmpPath, bytes);

    const after = await audioFingerprint(tmpPath);
    if (after !== before) {
      throw new TagWriteError(sourcePath, `audio changed during tagging (${before} → ${after})`);
    }

    await rename(tmpPath, destPath);
    return after;
  } catch (e) {
    await unlink(tmpPath).catch(() => {});
    if (e instanceof TagWriteError) throw e;
    throw new TagWriteError(sourcePath, e instanceof Error ? e.message : String(e));
  }
}
