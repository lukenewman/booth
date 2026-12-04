/**
 * Cloud backup's wire rules, shared by the Mac and the cloud. Pure: no Node or
 * Bun APIs, so the cloud build can import it.
 *
 * Objects are named by keyed hashes (`a/` audio bytes, `w/` a whole file, `t/`
 * a file's tag bytes, `f/` a Booth-made file), or by ULID for database
 * snapshots (`db/`) and the history logs taken with them (`log/…-a`, `-p`). The
 * cloud refuses any other name, so it can never be asked to sign a path.
 */

export const OBJECT_NAME =
  /^(?:[atwf]\/[0-9a-f]{64}|db\/[0-9A-HJKMNP-TV-Z]{26}|log\/[0-9A-HJKMNP-TV-Z]{26}-[ap])$/;

/** Plaintext bytes per encrypted piece. */
export const PIECE_SIZE = 524288;
/** Bytes of the object header that precedes the pieces. */
export const HEADER_SIZE = 32;
/** AES-GCM authentication tag after each piece. */
export const TAG_SIZE = 16;
/** Pieces per multipart upload part (about 16 MiB). */
export const PART_PIECES = 32;

/** How many pieces an object of `plainLength` bytes has: at least one, even when empty. */
export function pieceCount(plainLength: number): number {
  return Math.max(1, Math.ceil(plainLength / PIECE_SIZE));
}

/** Size of the stored object for `plainLength` bytes of plaintext. */
export function encryptedSize(plainLength: number): number {
  return HEADER_SIZE + TAG_SIZE * pieceCount(plainLength) + plainLength;
}
