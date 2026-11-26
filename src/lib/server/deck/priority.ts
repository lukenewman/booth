/** Files opened in the deck and not analysed yet: they go to the front of the analysis queue. */
import { kickAnalysisQueue } from '../analysis/queue';

const KEEP = 5;
let recent: string[] = [];

/**
 * Put a file at the front. Kicks the queue (a scan of every library file) only
 * when the front changed, so the deck polling an unanalysed track doesn't rescan
 * the library each time. Returns whether it kicked.
 */
export function wantSoon(fileId: string): boolean {
	if (recent[0] === fileId) return false;
	recent = [fileId, ...recent.filter((f) => f !== fileId)].slice(0, KEEP);
	kickAnalysisQueue();
	return true;
}

export function deckPriorityFiles(): string[] {
	return recent;
}
