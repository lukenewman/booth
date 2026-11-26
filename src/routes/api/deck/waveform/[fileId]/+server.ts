import { error } from '@sveltejs/kit';
import { existsSync, readFileSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { waveformPath } from '$lib/server/analysis/store';
import { decodeWaveforms } from '$lib/server/analysis/waveform';
import { encodeDeckWave } from '$lib/deck/waveform';

export const GET: RequestHandler = ({ params }) => {
	if (/[/\\]|\.\./.test(params.fileId)) throw error(400, 'Bad file id');
	const path = waveformPath(params.fileId);
	if (!existsSync(path)) throw error(404, 'No waveform');
	const w = decodeWaveforms(readFileSync(path));
	return new Response(encodeDeckWave(w.preview, w.detail), {
		headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=31536000, immutable' },
	});
};
