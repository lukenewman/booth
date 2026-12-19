import { env, setEnv } from '$lib/server/env';
import { writeSetting } from '$lib/server/settings';
import { isSafeToken, type Consumer, type Login } from './oauth';

/**
 * The desktop's Discogs credentials: the app's own key, and the login someone
 * approved, which lives in the settings file. Neither ever goes to the page.
 */

const TOKEN = 'DISCOGS_ACCESS_TOKEN';
const SECRET = 'DISCOGS_ACCESS_SECRET';
/** The personal access token Booth used before BOO-339. Never sent any more. */
const OLD_TOKEN = 'DISCOGS_TOKEN';

const read = (key: string) => env[key]?.trim() || null;

/**
 * Booth's registration with Discogs: `.env` when running from source, else
 * what the release build compiled in (see vite.config.ts). Only read here.
 */
export function consumer(): Consumer | null {
  const key = read('DISCOGS_CONSUMER_KEY') ?? import.meta.env.BOOTH_DISCOGS_KEY;
  const secret = read('DISCOGS_CONSUMER_SECRET') ?? import.meta.env.BOOTH_DISCOGS_SECRET;
  return key && secret ? { key, secret } : null;
}

export function savedLogin(): Login | null {
  const token = read(TOKEN);
  const secret = read(SECRET);
  return token && secret ? { token, secret } : null;
}

/** Connected before logging in existed: they need to log in once. */
export function hasOldToken(): boolean {
  return !!read(OLD_TOKEN) && !savedLogin();
}

/** Written to the file before any of it is used, and emptied rather than removed: an empty line outranks `.env`. */
function write(values: [string, string][]): void {
  for (const [key, value] of values) writeSetting(key, value);
  for (const [key, value] of values) setEnv(key, value);
}

export function saveLogin(l: Login): void {
  // Anything else (a newline above all) could add a line to the settings file.
  if (!isSafeToken(l.token) || !isSafeToken(l.secret)) throw new Error('Not a Discogs login');
  write([[TOKEN, l.token], [SECRET, l.secret], [OLD_TOKEN, '']]);
}

export function forgetLogin(): void {
  write([[TOKEN, ''], [SECRET, ''], [OLD_TOKEN, '']]);
}
