/**
 * Opens a ticket in Linear, and nothing else. The key sits beside people's accounts and backups, so
 * it should be able to do as little as Linear allows (see DEPLOY.md), and may not be allowed to read:
 * everything here is told ids, and only looks a ticket up to settle whether a failed create happened.
 */
const API = 'https://api.linear.app/graphql';
const TIMEOUT_MS = 10_000;

export interface LinearConfig { key: string; teamId: string; labelId: string }
export interface Ticket { id: string; title: string; description: string }

/** All three settings, or null. */
export function linearConfigFromEnv(env: Record<string, string | undefined>): LinearConfig | null {
	const [key, teamId, labelId] = ['KEY', 'TEAM', 'LABEL'].map((k) => env[`BOOTH_CLOUD_LINEAR_${k}`]?.trim() ?? '');
	return key && teamId && labelId ? { key, teamId, labelId } : null;
}

export function linear(o: LinearConfig & { fetch?: typeof fetch }) {
	const send = o.fetch ?? fetch;

	/** The answer's data, or why there is none: a status or one of Linear's code words, never its message, which can quote what was sent. */
	async function ask(query: string, variables: object): Promise<{ data: Record<string, unknown> } | { why: string }> {
		try {
			const res = await send(API, {
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: o.key },
				body: JSON.stringify({ query, variables }),
				redirect: 'error',
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			const body = (await res.json().catch(() => null)) as { data?: Record<string, unknown> | null; errors?: { extensions?: { code?: unknown } }[] } | null;
			const code = body?.errors?.[0]?.extensions?.code;
			if (!res.ok || body?.errors?.length || !body?.data) return { why: `${res.status}${typeof code === 'string' && /^[A-Z_]{1,40}$/.test(code) ? ` ${code}` : ''}` };
			return { data: body.data };
		} catch {
			return { why: 'no answer' };
		}
	}

	return {
		/**
		 * null once the ticket exists; otherwise why it doesn't, as far as can be told. The ticket's id is
		 * the caller's, so asking again can't make a second. No status is given: Triage takes it, being on.
		 */
		async open(t: Ticket): Promise<string | null> {
			const made = await ask('mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success } }', {
				input: { id: t.id, teamId: o.teamId, labelIds: [o.labelId], title: t.title, description: t.description },
			});
			if ('data' in made && (made.data.issueCreate as { success?: unknown } | null)?.success === true) return null;
			// It may be there all the same: the answer got lost, or this is a retry and Linear won't take an id twice.
			const found = await ask('query($id: String!) { issue(id: $id) { id } }', { id: t.id });
			if ('data' in found && (found.data.issue as { id?: unknown } | null)?.id === t.id) return null;
			return 'why' in made ? made.why : 'not created';
		},
	};
}
