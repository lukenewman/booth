/** Posts a feedback message to Booth Cloud, as it is (BOO-353). One try: the person has the button. */
import { FEEDBACK_TYPE, type FeedbackProblem } from '../../feedback';

/** Longer than Booth Cloud gives Linear, and long enough to wake it. */
const TIMEOUT_MS = 40_000;

/** null: it was sent and the ticket exists. */
export async function sendFeedback(o: { target: string | null; fetch: typeof fetch }, text: string): Promise<FeedbackProblem | null> {
	if (!o.target) return 'off';
	try {
		const res = await o.fetch(`${o.target}/feedback/v1/message`, {
			method: 'POST',
			headers: { 'content-type': FEEDBACK_TYPE },
			body: new TextEncoder().encode(text),
			redirect: 'error',
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		// 204 exactly: a page some network puts in the way answers 200.
		if (res.status === 204) return null;
		console.warn(`[feedback] not sent: Booth Cloud answered ${res.status}`);
		return res.status === 429 ? 'limit' : 'failed';
	} catch (e) {
		console.warn(`[feedback] not sent: ${(e as Error).name}`);
		return 'failed';
	}
}
