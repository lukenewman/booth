/**
 * Words for the Mac's Booth Cloud panel: sync problems in plain language,
 * recovery codes grouped for reading, and relative times. Pure, so the panel
 * and its check share them.
 */

/** Which side runs the older database version, from the migration each reports; null if the same or unknown. */
export function versionBehind(desktopMigration: string | null, cloudMigration: string | null): 'cloud' | 'desktop' | null {
  if (!desktopMigration || !cloudMigration || desktopMigration === cloudMigration) return null;
  // Migration file names sort in the order they apply.
  return cloudMigration < desktopMigration ? 'cloud' : 'desktop';
}

/** What's wrong with syncing, in plain words, or null when nothing is. */
export function syncProblem(s: { lastError: string | null; desktopMigration: string | null; cloudMigration: string | null }): string | null {
  const behind = versionBehind(s.desktopMigration, s.cloudMigration);
  if (behind === 'cloud') return 'Booth Cloud needs updating to match this version of Booth. Edits from your phone wait until it is.';
  if (behind === 'desktop') return 'Booth needs updating to match Booth Cloud. Edits from your phone wait until it is.';
  const e = s.lastError;
  if (!e) return null;
  // The sync loop's own messages are already plain.
  if (/^Booth (Cloud )?needs updating/.test(e)) return e;
  if (/→ 40[13]\b/.test(e)) return 'Booth Cloud no longer accepts this Mac. Disconnect, then connect again.';
  if (/→ 5\d\d\b/.test(e)) return 'Booth Cloud had a problem. Booth will keep trying.';
  if (/unable to connect|fetch failed|timed? ?out|econn|enotfound|network|abort/i.test(e)) return "Can't reach Booth Cloud. Booth will keep trying.";
  return 'Syncing with Booth Cloud paused. Booth will keep trying.';
}

/** A recovery code as XXXX-XXXX-XXXX-XXXX, whatever spacing it came with. */
export function groupRecoveryCode(code: string): string {
  return (code.toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g) ?? []).join('-');
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;

/** "just now", "10 seconds ago", "2 minutes ago", "3 hours ago", "2 days ago". */
export function agoText(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return plural(s, 'second');
  if (s < 3600) return plural(Math.floor(s / 60), 'minute');
  if (s < 86_400) return plural(Math.floor(s / 3600), 'hour');
  return plural(Math.floor(s / 86_400), 'day');
}

/** Time left as m:ss, never negative. */
export function countdownText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
