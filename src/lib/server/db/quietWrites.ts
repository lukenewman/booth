/**
 * Database writes that shouldn't count as "the library changed" for Booth
 * Cloud's snapshot push. Background analysis writes a row every few seconds for
 * hours; counted, each would make a whole-database upload due every minute.
 * Their results reach the cloud with the next snapshot something else causes.
 */
let quiet = 0;

/** Records `n` changes (SQLite's changes() after a write) as quiet. */
export function noteQuietChanges(n: number): void {
	quiet += n;
}

export function quietChanges(): number {
	return quiet;
}
