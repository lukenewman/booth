import { account } from './api';

/** Who Booth is logged in to Discogs as, asked once per login. */
export async function getUsername(): Promise<string> {
  // Held on to while Discogs answers, so a late answer can't name the next login's account.
  const a = account();
  a.username ??= ((await a.client.get('/oauth/identity')) as { username: string }).username;
  return a.username;
}
