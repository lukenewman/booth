// The page's waveform format: preview and detail only, round-tripped.
import { encodeDeckWave, decodeDeckWave, columnHeight, columnWhiteness } from '../src/lib/deck/waveform';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const preview = Uint8Array.from({ length: 400 }, (_, i) => i % 256);
const detail = Uint8Array.from({ length: 150 * 300 }, (_, i) => (i * 7) % 256);
const back = decodeDeckWave(encodeDeckWave(preview, detail));
assert(back.preview.length === 400 && back.preview.every((v, i) => v === preview[i]), 'preview round-trips');
assert(back.detail.length === detail.length && back.detail.every((v, i) => v === detail[i]), 'detail round-trips');
assert(back.columnsPerSecond === 150, '150 columns a second');
assert(columnHeight(0b101_10110) === 22 && columnWhiteness(0b101_10110) === 5, 'height and whiteness bits');
const empty = decodeDeckWave(encodeDeckWave(new Uint8Array(400), new Uint8Array(0)));
assert(empty.detail.length === 0, 'a track with no detail decodes');
if (failures) process.exit(1);
