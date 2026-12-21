/** The page whoever runs Booth Cloud reads the numbers on: totals across every copy, then the newest copies' latest reports. */
import type { UsageReport } from '../../src/lib/usageReport';
import type { UsageSummary } from './store';

const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n: number) => esc(n.toLocaleString('en-US'));
const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
const table = (head: string[], rows: string[][]) =>
	`<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;

const SOURCES: [string, keyof UsageReport['sources']][] = [['iTunes', 'itunes'], ['Folders', 'folders'], ['Discogs', 'discogs'], ['rekordbox', 'rekordbox'], ['Bandcamp', 'bandcamp']];

function sources(r: UsageReport): string {
	return SOURCES.flatMap(([name, key]) => {
		const s = r.sources[key];
		if (s === null) return [];
		return [typeof s === 'string' ? `${name} (${s})` : `${s.count} folders (${s.synced})`];
	}).join(', ');
}

const seconds = (s: number | null) => (s === null ? '' : `${s} s`);

function row({ receivedOn, report: r }: { receivedOn: string; report: UsageReport }): string[] {
	const attention = Object.entries(r.attention).filter(([, a]) => a.open || a.raised || a.settled);
	return [
		r.id.slice(0, 8),
		receivedOn,
		`${r.booth} · macOS ${r.macos} · ${r.chip}`,
		num(r.library.tracks),
		num(r.library.releases),
		num(r.library.playlists),
		`${num(r.library.withFile)} (${num(r.library.managed)} managed)`,
		sources(r),
		attention.map(([kind, a]) => `${kind} ${a.open} (+${a.raised} −${a.settled})`).join(', '),
		`${r.analysis.scope}, ${r.analysis.speed}${r.analysis.fastOnBattery ? ' on battery too' : ''}`,
		r.analysis.files ? `${num(r.analysis.files)} files, ${seconds(r.analysis.typicalSeconds)} typical, ${seconds(r.analysis.slowestSeconds)} slowest` : '',
		[`${r.backups.folders} folders`, ...r.backups.runs.map((b) => `${b.kind} ${b.took}, ${b.moved}`)].join('; '),
		[`${r.sticks.count} sticks`, ...r.sticks.syncs.map((s) => `${s.took}, ${s.tracks} tracks`)].join('; '),
	];
}

export function usagePage(all: UsageSummary, newest: { receivedOn: string; report: UsageReport }[]): string {
	const round = (n: number) => num(Number(n.toPrecision(3)));
	const body = all.copies
		? `<p><b>${plural(all.copies, 'copy', 'copies')}</b>, ${num(all.recent)} heard from in the last 14 days.</p>
<div>${table(['Across copies', 'Lowest', 'Average', 'Highest'], all.range.map((r) => [r.name, round(r.lowest), round(r.average), round(r.highest)]))}
${table(['Source', 'Copies'], SOURCES.map(([name, key]) => [name, num(all.sources[key])]))}
${table(['booth', 'Copies'], [...all.versions].sort((a, b) => b.booth.localeCompare(a.booth, 'en', { numeric: true })).map((v) => [v.booth, num(v.copies)]))}</div>
${newest.length < all.copies ? `<p>The ${num(newest.length)} heard from most recently:</p>` : ''}
${table(['Copy', 'Heard', 'On', 'Tracks', 'Releases', 'Playlists', 'With a file', 'Sources', 'Needs attention: open (week)', 'Analysis', 'Analysed this week', 'Backups this week', 'Stick syncs this week'], newest.map(row))}`
		: '<p>No reports yet.</p>';
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>booth usage</title>
<style>
:root { color-scheme: light dark }
body { font: 14px/1.5 system-ui, sans-serif; margin: 2rem }
div { display: flex; gap: 3rem; align-items: start }
table { border-collapse: collapse; margin: 1rem 0 2rem; font-variant-numeric: tabular-nums }
th, td { text-align: left; vertical-align: top; padding: .3rem 1rem .3rem 0; border-bottom: 1px solid #8884 }
</style></head><body><h1>booth usage</h1>
${body}
</body></html>`;
}
