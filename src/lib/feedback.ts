/**
 * A feedback message (BOO-353). `feedbackText` builds the one string that the dialog shows, Copy
 * copies and Send posts, id included, so nothing goes out that wasn't on screen. Shared with Booth
 * Cloud, which takes the string as it is; so this imports nothing.
 */
export const MAX_MESSAGE = 5000;
export const MAX_CONTACT = 200;
/** The log's share. */
export const MAX_LOG_BYTES = 64 * 1024;
/** The whole message. Linear takes 250,000 characters in a ticket, which this stays well under. */
export const MAX_FEEDBACK_BYTES = 128 * 1024;
/** Its own type, which no other site's page can send without asking first. */
export const FEEDBACK_TYPE = 'application/x-booth-feedback';

export interface FeedbackParts {
	/** Random, for this message only: sending it twice makes one ticket. */
	id: string;
	message: string;
	contact: string;
	/** The app's state and the log, as `GET /api/feedback` gave them; null: left out. */
	attached: string | null;
}

/** What GET /api/feedback answers. */
export interface FeedbackView {
	/** False in builds that never send; Copy still works. */
	sends: boolean;
	attached: string;
}

/** Why a message didn't go: this build never sends, the limit was reached, or anything else. */
export type FeedbackProblem = 'off' | 'limit' | 'failed';

const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').toWellFormed().trim();

export function feedbackText(p: FeedbackParts): string {
	const contact = clean(p.contact).replace(/\n+/g, ' ');
	return [
		`booth feedback 1\nid: ${p.id}`,
		`What happened:\n${clean(p.message)}`,
		...(contact ? [`Reply to:\n${contact}`] : []),
		...(p.attached === null ? [] : [p.attached]),
	].join('\n\n') + '\n';
}

const SHAPE = /^booth feedback 1\nid: ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\n\nWhat happened:\n(\S[^\n]*)\n/;

/** The id and the message's first line, if it's a message as above with something written in it; otherwise null. */
export function readFeedback(text: string): { id: string; firstLine: string } | null {
	const m = SHAPE.exec(text);
	if (!m || text.includes('\0') || new TextEncoder().encode(text).length > MAX_FEEDBACK_BYTES) return null;
	return { id: m[1], firstLine: m[2] };
}
