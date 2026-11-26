/**
 * The beat tracker's trained network (beat_this final0, MIT, exported to ONNX by
 * scripts/beatgrid/export_onnx.py). 79 MB, so it isn't bundled: Booth downloads
 * it once, on first analysis, from a Booth GitHub release, checks its hash, and
 * keeps it in its data folder. Reads process.env directly, not $lib/server/env,
 * because the analysis worker runs outside SvelteKit.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const MODEL_FILE = 'beat_this-final0.onnx';
export const MODEL_SHA256 = '7c16538bd9ac1c5395b7e534a1774daf636b40df6afc08a8bd9df2882928b39d';
export const MODEL_URL = `https://github.com/lukenewman/booth/releases/download/models-v1/${MODEL_FILE}`;

export class ModelUnavailableError extends Error {
	constructor(reason: string) {
		super(reason);
		this.name = 'ModelUnavailableError';
	}
}

export function modelPath(): string {
	return join(process.env.BOOTH_MODELS_PATH || join(homedir(), '.booth/models'), MODEL_FILE);
}

/**
 * Whether this machine can run the beat tracker: onnxruntime-node ships no Intel
 * Mac build here, and the Intel zip leaves the package out entirely.
 */
export function gridsSupported(): boolean {
	if (process.arch !== 'arm64') return false;
	try {
		// createRequire, not import.meta.resolve: Vite's SSR runtime lacks the latter.
		createRequire(import.meta.url).resolve('onnxruntime-node');
		return true;
	} catch {
		return false;
	}
}

async function sha256Of(path: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
	return hash.digest('hex');
}

const verified = new Set<string>();
const inFlight = new Map<string, Promise<string>>();

/** Downloads `url` to `path` unless a file with hash `sha` is already there. Never leaves a bad file at `path`. */
export function ensureModelFrom(url: string, sha: string, path: string, onProgress?: (bytes: number, total: number) => void): Promise<string> {
	if (verified.has(path)) return Promise.resolve(path);
	const running = inFlight.get(path);
	if (running) return running;
	const job = (async () => {
		if (existsSync(path) && (await sha256Of(path)) === sha) {
			verified.add(path);
			return path;
		}
		mkdirSync(dirname(path), { recursive: true });
		const part = `${path}.part`;
		try {
			let res: Response;
			try {
				res = await fetch(url);
			} catch (e) {
				throw new ModelUnavailableError(`couldn't download the analysis model: ${(e as Error).message}`);
			}
			if (!res.ok || !res.body) throw new ModelUnavailableError(`couldn't download the analysis model (HTTP ${res.status})`);
			const total = Number(res.headers.get('content-length') ?? 0);
			const hash = createHash('sha256');
			const out = await open(part, 'w');
			let bytes = 0;
			try {
				const reader = res.body.getReader();
				for (;;) {
					const { done, value: chunk } = await reader.read();
					if (done) break;
					hash.update(chunk);
					await out.write(chunk);
					bytes += chunk.length;
					onProgress?.(bytes, total);
				}
			} finally {
				await out.close();
			}
			if (hash.digest('hex') !== sha) throw new ModelUnavailableError('the downloaded analysis model was damaged');
			renameSync(part, path);
			verified.add(path);
			return path;
		} catch (e) {
			rmSync(part, { force: true });
			if (existsSync(path) && !verified.has(path)) rmSync(path, { force: true });
			throw e;
		} finally {
			inFlight.delete(path);
		}
	})();
	inFlight.set(path, job);
	return job;
}

export function ensureModel(onProgress?: (bytes: number, total: number) => void): Promise<string> {
	return ensureModelFrom(process.env.BOOTH_MODEL_URL || MODEL_URL, MODEL_SHA256, modelPath(), onProgress);
}
