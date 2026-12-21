/**
 * Takes names out of a log line (BOO-353): error messages quote file paths, and a
 * path is an artist and a track name. When unsure it removes too much. It imports
 * nothing, and doing it twice changes nothing more.
 */

const MEDIA = 'mp3|m4a|m4p|mp4|aac|alac|flac|wav|wave|aif|aiff|aifc|ogg|oga|opus|wma|wv|ape|dsf|jpg|jpeg|png|webp|gif|heic|pdf|zip|rar|7z|m3u8?|pls|cue|nfo|txt|log|asd|xml|plist';
const EXTENSIONS = `${MEDIA}|db|db-wal|db-shm|sqlite|pdb|dat|ext|2ex|json|bin|tmp|part|env|onnx|js|mjs|cjs|ts|svelte|node|dylib|app|musiclibrary|itl`;
/** The sites booth talks to. Any other address could be someone's own. */
const SITES = ['discogs.com', 'bandcamp.com', 'bcbits.com', 'apple.com', 'mzstatic.com', 'github.com', 'githubusercontent.com', 'youtube.com', 'huggingface.co'];

const QUOTED: RegExp[] = [
	/(?<![\p{L}\p{N}])'([^\n]*)'(?![\p{L}\p{N}])/gu,
	/(?<![\p{L}\p{N}])"([^\n]*)"/gu,
	/(?<![\p{L}\p{N}])`([^\n]*)`/gu,
	/“([^\n”]*)”/gu,
	/‘([^\n]*)’(?![\p{L}\p{N}])/gu,
];
/** A quote whose end was cut off with the rest of the line. */
const CUT_QUOTE = /(?<![\p{L}\p{N}])['"`“‘](?=[^\s])[^\n]*…$/u;
const PATH_START = /(?<![\p{L}\p{N}_<>./])(?:file:\/\/)?(?:~\/|\/(?=[^\s/]))/u;
const LAST_EXTENSION = new RegExp(`^.*\\.(${EXTENSIONS})(?![\\p{L}\\p{N}_])`, 'iu');
const LAST_MEDIA = new RegExp(`^.*\\.(${MEDIA})(?![\\p{L}\\p{N}_])`, 'iu');
const ENDS_IN = new RegExp(`\\.(${EXTENSIONS})$`, 'iu');

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface ScrubOptions {
	/** The account's name on the Mac. */
	user: string;
	/** Booth's own code: paths under it stay, from here on. */
	app: string;
}

export function createScrubber(o: ScrubOptions): (text: string) => string {
	const ownCode = new RegExp(`(?:file://)?${escaped(o.app.replace(/\/+$/, ''))}/([\\w@+.$/-]+\\.(?:js|mjs|cjs|ts|svelte)(?::\\d+)*)`, 'g');
	const user = o.user.length >= 3 ? new RegExp(`(?<![\\p{L}\\p{N}])${escaped(o.user)}(?![\\p{L}\\p{N}])`, 'giu') : null;

	function line(text: string): string {
		// What must survive the rules below waits outside the line, marked by characters nothing else uses.
		const kept: string[] = [];
		const keep = (s: string) => `\uE000${kept.push(s) - 1}\uE001`;
		let s = text.replace(/\u001b\[[\d;]*[A-Za-z]/g, '').replace(/[\uE000\uE001\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');

		s = s.replace(ownCode, (_, path: string) => keep(path));
		s = s.replace(/\((?:evaluating|reading|setting|in) '[\w.$()[\]?]{1,80}'\)/g, (m) => keep(m));
		s = s.replace(/\b(?!file:)[a-z][a-z0-9+.-]*:\/\/([^\s/'"`”’)>\]]*)[^\s'"`”’)>\]]*/gi, (_, host: string) => {
			const h = host.replace(/^.*@/, '').replace(/:\d+$/, '').toLowerCase();
			if (h === 'localhost' || h === '127.0.0.1') return keep(h);
			return keep(SITES.find((site) => h === site || h.endsWith(`.${site}`)) ?? '<site>');
		});
		s = s.replace(/(?<![\w/.<])(\/(?:api|_app)(?:\/[\w.~-]+)*(?::\d+)*)[^\s'")]*/g, (_, route: string) => keep(route));

		for (const re of QUOTED) {
			s = s.replace(re, (_, inside: string) => {
				const ext = ENDS_IN.exec(inside)?.[1]?.toLowerCase();
				const path = inside.includes('/');
				return keep(ext ? `<${ext} ${path ? 'path' : 'file'}>` : path ? '<path>' : '<name>');
			});
		}
		s = s.replace(CUT_QUOTE, '<name>…');

		for (let at = PATH_START.exec(s); at; at = PATH_START.exec(s)) {
			const rest = s.slice(at.index);
			const upTo = LAST_EXTENSION.exec(rest);
			// With no file type to say where the path ends, the rest of the line may be part of it.
			s = s.slice(0, at.index) + (upTo ? keep(`<${upTo[1].toLowerCase()} path>`) + rest.slice(upTo[0].length) : '<path>');
		}
		for (let media = LAST_MEDIA.exec(s); media; media = LAST_MEDIA.exec(s)) {
			const tag = /^\s*(?:\[[\w -]+\] )?/.exec(s)![0].length;
			const colon = media[0].lastIndexOf(': ');
			const from = colon < tag ? tag : colon + 2;
			s = s.slice(0, from) + keep(`<${media[1].toLowerCase()} file>`) + s.slice(media[0].length);
		}

		s = s.replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, '<email>');
		s = s.replace(/(\w*(?:token|secret|password|signature|api_?key))=[^\s,&;]+/gi, '$1=<key>');
		s = s.replace(/\b(Bearer|Basic) [^\s,;]+/g, '$1 <key>');
		s = s.replace(/(?<![\w<])(?=[\w+=-]*\d)(?=[\w+=-]*[A-Za-z])[\w+=-]{32,}/g, '<key>');
		if (user) s = s.replace(user, '<user>');
		// Anything kept can hold something kept before it.
		for (let i = 0; i < 6 && s.includes('\uE000'); i++) s = s.replace(/\uE000(\d+)\uE001/g, (_, n: string) => kept[Number(n)]);
		return s;
	}
	return (text) => text.split('\n').map(line).join('\n');
}
