/** Counting requests from people who aren't signed in: in memory only, so no address is ever kept. */
const MINUTE = 60_000;

/** What counts as one sender: an IPv4 address, or an IPv6 network (/64), since one home has all of its addresses. */
export function network(address: string): string {
	const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
	if (v4 || !address.includes(':')) return v4 ?? address;
	const [head, tail] = address.toLowerCase().split('::');
	const start = head ? head.split(':') : [];
	const end = tail ? tail.split(':') : [];
	const gap = tail === undefined ? 0 : Math.max(0, 8 - start.length - end.length);
	return [...start, ...Array<string>(gap).fill('0'), ...end].slice(0, 4).map((h) => h.replace(/^0+(?=.)/, '')).join(':');
}

/** Counts recent events per key; keys with nothing recent are dropped. */
export function limiter({ max, within }: { max: number; within: number }) {
	const seen = new Map<string, number[]>();
	let swept = 0;
	const recent = (key: string, now: number) => (seen.get(key) ?? []).filter((t) => t > now - within);
	return {
		full: (key: string, now: number) => recent(key, now).length >= max,
		note(key: string, now: number): void {
			if (now - swept > MINUTE) {
				swept = now;
				for (const k of seen.keys()) if (!recent(k, now).length) seen.delete(k);
			}
			seen.set(key, [...recent(key, now), now]);
		},
	};
}
