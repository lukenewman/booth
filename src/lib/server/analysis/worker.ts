/**
 * Analysis worker: its own process, because an onnxruntime session holds about
 * 1.6 GB it never gives back and Bun crashes tearing onnxruntime down. Reads one
 * JSON job per stdin line ({ fileId, path, wavePath }), writes the waveforms to
 * `${wavePath}.tmp` and one JSON result per stdout line. Never touches the
 * database: the server is the only writer. Exits with process.exit() for the
 * teardown reason. BOOTH_ANALYSIS_NO_GRID=1 runs it waveform-only.
 */
import { analyzeFile } from './analyzeFile';
import { encodeWaveforms } from './waveform';
import { gridsSupported, modelPath } from './model';
import type { BeatModel } from './beats';

let model: BeatModel | null = null;
if (gridsSupported() && !process.env.BOOTH_ANALYSIS_NO_GRID) {
	try {
		model = await (await import('./beats')).onnxBeatModel(modelPath());
	} catch (e) {
		process.stderr.write(`[analysis worker] beat model unavailable, waveforms only: ${(e as Error).message}\n`);
	}
}

const send = (msg: object) => process.stdout.write(JSON.stringify(msg) + '\n');
send({ ready: true, grids: model !== null });

for await (const line of console) {
	if (!line.trim()) continue;
	let job: { fileId: string; path: string; wavePath: string };
	try {
		job = JSON.parse(line);
	} catch {
		continue;
	}
	try {
		const started = performance.now();
		const a = await analyzeFile(job.path, model);
		if (a.waveforms) await Bun.write(`${job.wavePath}.tmp`, encodeWaveforms(a.waveforms));
		const { waveforms: _, ...rest } = a;
		send({ fileId: job.fileId, ok: true, tookMs: Math.round(performance.now() - started), analysis: rest });
	} catch (e) {
		send({ fileId: job.fileId, ok: false, error: String((e as Error).message ?? e) });
	}
}
process.exit(0);
