/**
 * Send feedback (BOO-353): the message being written, and sending it. It outlives the dialog, so a message
 * closed by accident or that didn't send is still there; how to reach the person is forgotten on closing.
 */
import { feedbackText, type FeedbackProblem, type FeedbackView } from '$lib/feedback';
import { toast } from './toast.svelte';

class FeedbackStore {
  open = $state(false);
  message = $state('');
  contact = $state('');
  /** Send the app's state and log along. */
  attach = $state(true);
  phase = $state<'loading' | 'unreadable' | 'writing' | 'sending' | 'sent'>('loading');
  /** Why the last try didn't go. */
  problem = $state<FeedbackProblem | null>(null);
  #view = $state.raw<FeedbackView | null>(null);
  #id = $state('');
  /** The text last tried. It may have arrived with its answer lost, so only that same text keeps its id. */
  #tried: string | null = null;

  /** False in builds that never send. */
  sends = $derived(this.#view?.sends ?? false);
  /** Exactly what is shown, copied and sent. */
  text = $derived(feedbackText({ id: this.#id, message: this.message, contact: this.contact, attached: this.attach ? (this.#view?.attached ?? null) : null }));
  written = $derived(this.message.trim() !== '');

  async show(): Promise<void> {
    if (this.open) return;
    this.open = true;
    if (this.phase === 'sending') return; // closed on its way out, and looked at again
    this.attach = true;
    this.problem = null;
    await this.load();
  }

  /** The state and log as they are now; they hold still from here on. */
  async load(): Promise<void> {
    this.phase = 'loading';
    this.#view = null;
    this.#id = crypto.randomUUID();
    this.#tried = null;
    try {
      const res = await fetch('/api/feedback');
      if (!res.ok) throw new Error();
      this.#view = await res.json();
      this.phase = 'writing';
    } catch {
      this.phase = 'unreadable';
    }
  }

  /** Called after any change to what will be sent. */
  edited(): void {
    if (this.#tried === null || this.#tried === this.text) return;
    this.#id = crypto.randomUUID();
    this.#tried = null;
  }

  async send(): Promise<void> {
    if (this.phase !== 'writing' || !this.written) return;
    this.phase = 'sending';
    this.problem = null;
    const text = this.text;
    this.#tried = text;
    let problem: FeedbackProblem | null = 'failed';
    try {
      const res = await fetch('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      if (res.ok) problem = ((await res.json()) as { problem: FeedbackProblem | null }).problem;
    } catch {
      // Booth itself didn't answer.
    }
    this.problem = problem;
    this.phase = problem === null ? 'sent' : 'writing';
    if (problem === null) this.message = '';
    if (this.open) return;
    this.contact = '';
    toast.show(problem === null ? 'Your feedback arrived. Thank you.' : 'Your feedback didn’t send. Open Send feedback to try again.', { kind: problem === null ? 'success' : 'error', duration: 6000 });
  }

  close(): void {
    this.open = false;
    if (this.phase !== 'sending') this.contact = '';
  }
}

export const feedback = new FeedbackStore();
