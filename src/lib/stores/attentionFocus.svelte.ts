/**
 * The track a "Missing" mark was clicked for (BOO-262): Needs attention opens
 * at its missing file, even one left as it is. Read once and cleared.
 */
export const attentionFocus = $state<{ trackId: string | null }>({ trackId: null });
