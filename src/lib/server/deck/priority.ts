/** Files opened in the deck and not analysed yet: they go to the front of the analysis queue. */
import { kickAnalysisQueue } from '../analysis/queue';

const KEEP = 5;
let recent: string[] = [];

export function wantSoon(fileId: string): void {
	recent = [fileId, ...recent.filter((f) => f !== fileId)].slice(0, KEEP);
	kickAnalysisQueue();
}

export function deckPriorityFiles(): string[] {
	return recent;
}
