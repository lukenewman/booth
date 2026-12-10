// Browse's nav parsing: old Add → Discogs links land on Browse → All and ask for the Discogs search on arrival.
import { parseNav } from '../src/lib/nav';

function eq(a: unknown, e: unknown, m: string) {
  if (JSON.stringify(a) !== JSON.stringify(e)) { console.error(`FAIL ${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(e)}`); process.exit(1); }
}
eq(parseNav('add:discogs'), { nav: { section: 'library', item: 'all' }, entityHint: 'releases', openDiscogs: true }, 'old add link');
eq(parseNav('library:unvetted').openDiscogs, false, 'normal nav');
eq(parseNav('add').nav, { section: 'library', item: 'all' }, 'malformed add');
eq(parseNav('add').openDiscogs, true, 'malformed add still a Discogs link');
eq(parseNav(null), { nav: { section: 'library', item: 'all' }, entityHint: null, openDiscogs: false }, 'no nav');
eq(parseNav('library:all-tracks'), { nav: { section: 'library', item: 'all' }, entityHint: 'tracks', openDiscogs: false }, 'legacy all-tracks');
eq(parseNav('hub:library').nav, { section: 'hub', item: 'library' }, 'hub');
console.log('ok verify-browse-nav');
