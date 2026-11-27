/** A row's readiness, but the deck's answer for the track it has open: edits there show in the list at once, without a refetch. */
import { deck } from '$lib/stores/deck.svelte';
import type { Prep } from './prep';

export function livePrep(t: { id: string; prep?: Prep | null }): Prep | null {
	return deck.track?.trackId === t.id && deck.track.prep ? deck.track.prep : (t.prep ?? null);
}
