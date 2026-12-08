// The wording a gallery frame shows, as keys that compare across states (BOO-214). Numbers,
// counts, times and dates become #, so "203 songs…" and "12 songs…" are the same copy.

/** A text node's key, or null when it's no wording to review (a status mark, a gear). */
export function textKey(raw: string): string | null {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (!/\p{L}/u.test(s)) return null;
  return s.replace(/\d[\d,.:]*/g, '#').replace(/# (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, '# Mon');
}

/**
 * Every visible text node under root with its key. `read` gives a node's own wording, for nodes
 * the gallery is showing a suggested edit in.
 */
export function textNodes(root: Node, read: (node: Text) => string = (n) => n.nodeValue ?? ''): { node: Text; key: string }[] {
  const out: { node: Text; key: string }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const key = textKey(read(n as Text));
    if (key && (n.parentElement?.getClientRects().length ?? 0) > 0) out.push({ node: n as Text, key });
  }
  return out;
}

/** Applied notes' wording counts as reviewed: their old wording, the suggestion and what went in. */
export function reviewedKeys(notes: { done: boolean; key: string; suggestion: string; applied?: string[] }[]): Set<string> {
  const out = new Set<string>();
  for (const n of notes) {
    if (!n.done) continue;
    for (const raw of [n.key, n.suggestion, ...(n.applied ?? [])]) {
      const k = textKey(raw);
      if (k) out.add(k);
    }
  }
  return out;
}

export type HighlightMode = 'first' | 'only' | 'off';

/**
 * Which keys to mark in each state. 'first': where a key first appears in gallery order, so
 * reading top to bottom shows each piece of copy once. 'only': keys no other state shows.
 */
export function highlights(order: string[], texts: Record<string, string[]>, mode: HighlightMode): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (mode === 'off') return Object.fromEntries(order.map((id) => [id, []]));
  if (mode === 'first') {
    const seen = new Set<string>();
    for (const id of order) {
      out[id] = (texts[id] ?? []).filter((k) => !seen.has(k));
      out[id].forEach((k) => seen.add(k));
    }
    return out;
  }
  const count = new Map<string, number>();
  for (const id of order) for (const k of new Set(texts[id] ?? [])) count.set(k, (count.get(k) ?? 0) + 1);
  for (const id of order) out[id] = (texts[id] ?? []).filter((k) => count.get(k) === 1);
  return out;
}
