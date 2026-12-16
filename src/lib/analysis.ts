/**
 * Asking Booth to analyse a track, a release or a playlist (BOO-181): analysis
 * runs on request, so these are the ways in besides sticks and the deck.
 */
import { toast } from '$lib/stores/toast.svelte';
import { analysis } from '$lib/stores/analysis.svelte';
import type { BpmProvider } from '$lib/bpm';

export type AnalysisTarget = { kind: 'track' | 'release' | 'playlist'; id: string };

/** Whether a BPM already comes from Booth's analysis (or a grid fixed by hand). */
export const fromBoothAnalysis = (provider: BpmProvider | null | undefined): boolean => provider === 'booth' || provider === 'edit';

export async function analyse(target: AnalysisTarget): Promise<void> {
	let r: { files: number; analysed: number } | undefined;
	try {
		const res = await fetch('/api/analysis', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ analyse: target }),
		});
		if (!res.ok) throw new Error(String(res.status));
		r = (await res.json()).requested;
	} catch {
		toast.show('Couldn’t start the analysis. Try again.', { kind: 'error' });
		return;
	}
	if (!r || r.files === 0) toast.show('No audio files here to analyze.');
	else if (r.analysed >= r.files) toast.show(r.files === 1 ? 'Already analyzed.' : `All ${r.files} tracks are already analyzed.`);
	else {
		const left = r.files - r.analysed;
		toast.show(left === 1 ? 'Analyzing 1 track…' : `Analyzing ${left} tracks…`, { kind: 'success' });
		void analysis.load(); // the title bar's icon shows it at once
	}
}
