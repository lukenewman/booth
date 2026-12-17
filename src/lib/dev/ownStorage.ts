// The first run's dev frames share an address with the real app, and so its browser storage (BOO-205).
// This gives a frame its own, gone on reload: closing a callout in there mustn't close it for real.
// Import it before anything that reads storage as it loads.
const kept = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, String(v)),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
    key: (n: number) => [...kept.keys()][n] ?? null,
    get length() { return kept.size; },
  },
});
