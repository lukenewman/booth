/**
 * The second scrub of the log before it's attached to feedback (BOO-353): the library's own names.
 * The first (log/scrub.ts) goes by where a name stands, in a path or in quotes; this one knows the names.
 * It compares words, so case, accents and punctuation don't matter.
 */
import type { Database } from 'bun:sqlite';

/**
 * Words the log itself is made of, and other everyday ones. A name that is just one of these stays:
 * it says nothing alone, and a track called "Error" would otherwise blank every error.
 */
const EVERYDAY = new Set(
	`about above across active added adding after again album albums alone already also always analysed analysis another answer anything apple
	artist artists asleep audio away back backup backups bandcamp battery beat beats because been before began begin being below best better between
	black blue body booth both break broken build busy bytes cache call called came cancelled cannot change changed changes chip chunks clean clear
	clock close closed cloud code cold come connect connected connection copied copies copy could count crash created cues dark data database date days
	dead deck deep default delete deleted desktop different disk does doing done down download downloaded downloading drive drop each earth else empty
	end ended enough enter entry error errors even ever every everything exit expected export extra fail failed failure fast feel feeling fetch
	file files find fine finished fire first fixed folder folders forever format found four free fresh from full function gave genre genres give given
	goes going gone good grid grids half hand hard have head heart held help here high hold home hour hours house however http import imported
	importing info inside into invalid issue item items itunes itself just keep kept keys kind know label large last late later least left less let
	level library life light like limit line lines list little live load loaded loading local lock locked long longer look looking lost love made main
	make making managed managing many maximum memory message migration mind minute minutes missing mode model module more most move moved movement moves
	moving much music must name named names native need needs network never next night node normal normally nothing null number numbers object off
	offline old once one only open opened opening option order other output over page parse part pass past path paths pending people phase phone place
	play played player playing playlist playlists please plugged point port present press process processing progress promise query queue queued quit
	quite rate reach read reading ready real really reason rebuilt received record records red refused release released releases reload remove removed
	renamed replay report request requests reset resolve response restart restore result results resume retry return right rise rock room round route
	run running runs safe same save saved scan scanned second seconds section seen selected send sent server service session settings setup
	share short should show side signal silent since size skipped sleep slow small snapshot some something soon sound source sources space speed spotify
	stack stale stalled start started starting state status stay step stick sticks still stop stopped store stuck style such summary sync synced
	syncing system table take taken target task tempo temporary test text than that their them then there these they thing things think this those three
	through time timed timeout times title today together tomorrow took total track tracks tried true false trying turn twice type undefined under
	unexpected unknown unsupported until update updated updates upload used user using usual valid value version very view volume wait waiting walk want
	warn warning watch water waveform week well went were what when where which while white whole will window with within without word words work worked worker
	workers working world would write writing written wrong year years yellow your zero`.split(/\s+/),
);
const MIN_LETTERS = 4;
/** Between two words of one name: ' - ', '_', ' (' and the like. */
const MAX_GAP = 5;

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const plain = (word: string) => word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const wordsOf = (name: string) => (name.match(WORD) ?? []).map(plain).filter(Boolean);
/** Scripts where a whole name can be two characters. */
const NOT_LATIN = /[^\p{Script=Latin}\P{L}]/u;

function worthRemoving(words: string[]): boolean {
	const all = words.join('');
	if (!/\p{L}/u.test(all)) return false; // '1999', '24/7': would take the log's own numbers and times
	if (all.length < (NOT_LATIN.test(all) ? 2 : MIN_LETTERS)) return false;
	return words.length > 1 || !EVERYDAY.has(all);
}

/** What must stay whatever the library holds: a line's time, level and [tag], booth's own code in a stack trace, and what the first scrub put in. */
const KEPT = /^\d{4}-\d\d-\d\dT[\d:.]+Z +(?:info|warn|error) +(?:\[[\w -]+\])?|^\s+at .*\.(?:js|mjs|cjs|ts|svelte)(?::\d+)*\)?$|<[\w ]+>/gm;

export function createNameScrub(names: Iterable<string>): (text: string) => string {
	const known = new Set<string>();
	let longest = 0;
	const add = (words: string[]) => {
		if (!worthRemoving(words)) return;
		known.add(words.join(' '));
		longest = Math.max(longest, words.length);
	};
	for (const name of names) {
		add(wordsOf(name));
		// 'Title (Original Mix)' is as often written without the bracket.
		const bare = name.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ');
		if (bare !== name) add(wordsOf(bare));
	}
	if (!known.size) return (text) => text;

	return (text) => {
		const kept = [...text.matchAll(KEPT)].map((m) => [m.index, m.index + m[0].length] as const);
		let k = 0;
		const words: { word: string; from: number; to: number }[] = [];
		for (const m of text.matchAll(WORD)) {
			while (k < kept.length && kept[k][1] <= m.index) k++;
			const inKept = k < kept.length && kept[k][0] <= m.index;
			words.push({ word: inKept ? '' : plain(m[0]), from: m.index, to: m.index + m[0].length });
		}
		// Every name found, overlapping ones too, so none is left half standing.
		const cuts: [from: number, to: number][] = [];
		for (let i = 0; i < words.length; i++) {
			let joined = '';
			let end = -1;
			for (let j = i; j < words.length && j - i < longest && words[j].word; j++) {
				if (j > i) {
					const gap = text.slice(words[j - 1].to, words[j].from);
					if (gap.length > MAX_GAP || gap.includes('\n')) break;
				}
				joined += (j > i ? ' ' : '') + words[j].word;
				if (known.has(joined)) end = words[j].to;
			}
			if (end < 0) continue;
			const last = cuts.at(-1);
			if (last && words[i].from < last[1]) last[1] = Math.max(last[1], end);
			else cuts.push([words[i].from, end]);
		}
		let out = '';
		let at = 0;
		for (const [from, to] of cuts) {
			out += text.slice(at, from) + '<name>';
			at = to;
		}
		return out + text.slice(at);
	};
}

/** Every name in the library: people, music, playlists, sticks, and what playlists remember of music that's gone. */
export function libraryNames(db: Database): string[] {
	const from = [
		['artist', 'name'], ['release', 'title'], ['release', 'label'], ['track', 'title'], ['track', 'album'],
		['playlist', 'name'], ['playlist_folder', 'name'], ['playlist_section', 'name'], ['stick', 'name'],
		['playlist_track', 'snap_artist'], ['playlist_track', 'snap_title'], ['playlist_track', 'snap_album'],
		['playlist_release', 'snap_artist'], ['playlist_release', 'snap_title'],
	];
	const sql = from.map(([table, column]) => `SELECT ${column} AS name FROM ${table} WHERE ${column} <> ''`).join(' UNION ');
	return (db.prepare(sql).all() as { name: string }[]).map((r) => r.name);
}
