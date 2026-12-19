/** The one page Luke reads the numbers on: a few totals, then each copy's latest report. */
import type { UsageReport } from '../src/lib/usageReport.ts';
import type { openStore } from './store.ts';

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

export function adminPage(rows: ReturnType<ReturnType<typeof openStore>['latest']>, today: string): string {
	const since = new Date(Date.parse(`${today}T00:00:00Z`) - 14 * 24 * 60 * 60_000).toISOString().slice(0, 10);
	const recent = rows.filter((r) => r.receivedOn >= since).length;
	const tracks = rows.reduce((n, r) => n + r.report.library.tracks, 0);
	const versions = new Map<string, number>();
	for (const { report } of rows) versions.set(report.booth, (versions.get(report.booth) ?? 0) + 1);
	const body = rows.length
		? `<p><b>${plural(rows.length, 'copy', 'copies')}</b>, ${num(recent)} heard from in the last 14 days, <b>${plural(tracks, 'track', 'tracks')}</b> between them.</p>
<div>${table(['Source', 'Copies'], SOURCES.map(([name, key]) => [name, String(rows.filter((r) => r.report.sources[key] !== null).length)]))}
${table(['booth', 'Copies'], [...versions].sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true })).map(([v, n]) => [v, String(n)]))}</div>
${table(['Copy', 'Heard', 'On', 'Tracks', 'Releases', 'Playlists', 'With a file', 'Sources', 'Needs attention: open (week)', 'Analysis', 'Analysed this week', 'Backups this week', 'Stick syncs this week'], rows.map(row))}`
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
