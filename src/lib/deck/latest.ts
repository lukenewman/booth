/** Latest call wins: `begin()` before an async load, `isCurrent()` after each await. */
export function latest() {
	let seq = 0;
	return {
		begin: () => ++seq,
		isCurrent: (n: number) => n === seq,
	};
}
