/** What a record dropped or picked onto a playlist did, as a toast. */
export function dropMessage(r: { kind: 'crated' | 'tracks'; added: number }, name: string): [string, { kind: 'success' | 'info' }] {
  if (r.kind === 'crated') return r.added ? [`Added to the ${name} crate`, { kind: 'success' }] : ['Already in the crate', { kind: 'info' }];
  if (!r.added) return [`Already in ${name}`, { kind: 'info' }];
  return [`Added ${r.added} track${r.added === 1 ? '' : 's'} to ${name}`, { kind: 'success' }];
}
