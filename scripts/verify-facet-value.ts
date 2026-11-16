/**
 * Facet values are stored as JSON; the source panels show them as people
 * read them: no quote marks, lists joined, timestamps as dates.
 *
 * Run: bun verify scripts/verify-facet-value.ts
 */
import { facetValue } from '../src/lib/facetLabel';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
const cases: [string, string][] = [
  ['"House"', 'House'],
  ['"recovered"', 'recovered'],
  ['256', '256'],
  ['["Electronic","Techno"]', 'Electronic, Techno'],
  ['[2142209922]', '2142209922'],
  ['"2017-01-28T12:00:00.000Z"', '2017-01-28'],
  ['"2025-08-25"', '2025-08-25'],
  ['not json', 'not json'],
  ['{"a":1}', '{"a":1}'],
];
for (const [raw, want] of cases) {
  const got = facetValue(raw);
  if (got !== want) fail(`${raw} → ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}
console.log('PASS verify-facet-value');
