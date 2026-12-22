/** Feedback with the real library, log and network (BOO-353). */
import type { FeedbackProblem, FeedbackView } from '$lib/feedback';
import { round2 } from '$lib/usageReport';
import { analysisActive, analysisStatus } from '../analysis/queue';
import { getDb } from '../db';
import { runningLog } from '../log/install';
import { jobsNow } from '../log/live';
import { boothVersion, chip, macosVersion } from '../machine';
import { connectedSources, serviceTarget } from '../usage/live';
import { attachedText } from './attach';
import { sendFeedback } from './send';

function analysis(): string {
	if (!analysisActive()) return 'off';
	const s = analysisStatus();
	const now = s.done < s.total ? `${s.done} of ${s.total} files done, ${s.running} working` : 'nothing waiting';
	return [
		now,
		`${round2(s.analysed)} of ${round2(s.library)} files analysed in all, ${s.failed} failed`,
		s.scope === 'library' ? 'whole library' : 'on request',
		s.mode === 'fast' ? 'fast' : 'normal speed',
		...(s.onBattery ? ['on battery'] : []),
		...(s.stalled ? ['workers won’t start'] : []),
		...(s.ffmpeg ? [] : ['no ffmpeg']),
		`beat model ${s.model}`,
	].join(', ');
}

export function feedbackView(): FeedbackView {
	const log = runningLog();
	log?.flush();
	return {
		sends: serviceTarget() !== null,
		attached: attachedText(getDb(), {
			now: new Date(),
			booth: boothVersion(),
			macos: macosVersion(),
			chip: chip(),
			desktop: !!globalThis.__boothDesktop,
			upFor: process.uptime(),
			connected: connectedSources(),
			analysis,
			jobs: jobsNow,
			log: log?.path ?? null,
		}),
	};
}

export const send = (text: string): Promise<FeedbackProblem | null> => sendFeedback({ target: serviceTarget(), fetch }, text);
