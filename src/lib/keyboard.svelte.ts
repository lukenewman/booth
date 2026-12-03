/**
 * Global keyboard dispatcher for the explorer.
 *
 *   /          focus search
 *   s          star selected track (opens the scanner in add:discogs)
 *   v          mark open release vetted, advance in the Unvetted queue
 *   Tab        toggle tracks ↔ releases lens (app-wide)
 *   ↑/↓        move highlight in listview
 *   ⏎          add CTA in detail (when present)
 *   Esc        clear search input / close scanner / blur input
 *   ⌘Z         undo last add (no bare-key shortcut: it removes from Discogs)
 *   a          add focused track to a playlist
 *   c          add focused release to a gig's crate
 *   ?          toggle shortcut overlay
 *   d          open / close the track deck
 *   + −        zoom the deck (while it's open)
 */

export interface KeyboardActions {
  focusSearch: () => void;
  openScanner: () => void;
  moveDown: () => void;
  moveUp: () => void;
  commit: () => void;
  cancel: () => void;
  undoLast: () => void;
  toggleEntity: () => void;
  toggleShortcuts: () => void;
  toggleStar: () => void;
  markVetted: () => void;
  editTags: () => void;
  navRailNext: () => void;
  navRailPrev: () => void;
  togglePlay: () => void;
  addToPlaylist: () => void;
  addToCrate: () => void;
  removeFromPlaylist: () => void;
  toggleDeck: () => void;
  /** ⇧G: compare mode in the open deck. False when the deck isn't open, so ⇧G edits genres as g does. */
  toggleCompare: () => boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  /** Nudge the open deck's grid by this many ms. */
  nudgeGrid: (ms: number) => void;
  /** Hot cue pad 0–7 (A–H): jump if set, else set it; `exact` skips the snap to the beat. */
  hotCue: (num: number, exact: boolean) => void;
  addMemoryCue: (exact: boolean) => void;
}

export interface KeyboardGuards {
  isScannerOpen: () => boolean;
  /**
   * True when a scan button is mounted — i.e. we are in Add → Discogs, the
   * only view that renders one. Element presence is the signal, the same way
   * `isEntityToggleSuppressed` reads the toolbar toggle.
   */
  isScannerAvailable: () => boolean;
  /** True when the toolbar toggle is hidden (e.g. Add → Discogs is release-only). */
  isEntityToggleSuppressed: () => boolean;
}

export function installKeyboard(actions: KeyboardActions, guards: KeyboardGuards): () => void {
  function onKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    const inEditable =
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.isContentEditable;

    // Esc always (clear search / close scanner / blur input)
    if (e.key === 'Escape') {
      e.preventDefault();
      actions.cancel();
      return;
    }

    // Cmd/Ctrl+Z always (overrides browser undo on body)
    if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
      // In a text field ⌘Z undoes the typing (the deck's BPM field, a cue name, search).
      if (inEditable) return;
      e.preventDefault();
      actions.undoLast();
      return;
    }

    // Every other shortcut is a bare key. With ⌘/Ctrl/⌥ held the key belongs
    // to the browser or the OS: ⌘C used to be taken as "add to crate", so text
    // could never be copied (and ⌘S / ⌘V would star or vet).
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    // Tab toggles the tracks/releases lens app-wide. Skip when:
    //   - any modifier is held (Shift+Tab = reverse focus traversal, etc.)
    //   - focus is inside an input/textarea (preserve standard tabbing
    //     between form fields, even though there's only one input today)
    //   - the current rail item suppresses the toggle (Add → Discogs)
    if (
      e.key === 'Tab'
      && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey
      && !inEditable
      && !guards.isEntityToggleSuppressed()
    ) {
      e.preventDefault();
      actions.toggleEntity();
      return;
    }

    if (e.key === ' ' && !inEditable) {
      e.preventDefault();
      actions.togglePlay();
      return;
    }

    if (inEditable) {
      if (e.key === 'Enter') { e.preventDefault(); actions.commit(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); actions.moveDown(); return; }
      if (e.key === 'ArrowUp')   { e.preventDefault(); actions.moveUp();   return; }
      return;
    }

    if (e.key === '[')                                      { e.preventDefault(); actions.navRailPrev();    return; }
    if (e.key === ']')                                      { e.preventDefault(); actions.navRailNext();    return; }
    if (e.key === '/')                                     { e.preventDefault(); actions.focusSearch();    return; }
    // `s` is context-split: the scanner in Add → Discogs, starring everywhere
    // else. Nothing is taken away — openScanner is DOM-driven (it clicks the
    // scan button) and that button only renders in the add view, so `s` was
    // already inert outside it. The split is keyed to which page you are on:
    // a stable, visually unmistakable context, unlike player state. And it is
    // total, not overlapping — Add → Discogs lists search hits, which are not
    // library entities and cannot be starred.
    if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      if (guards.isScannerAvailable()) {
        // Already open: stay inert rather than falling through to starring.
        if (!guards.isScannerOpen()) actions.openScanner();
      } else {
        actions.toggleStar();
      }
      return;
    }
    if (e.key === 'v' || e.key === 'V')                     { e.preventDefault(); actions.markVetted();     return; }
    // ⇧G is the deck's compare mode while the deck is open; g stays genres & styles.
    if (e.key === 'G' && e.shiftKey && actions.toggleCompare()) { e.preventDefault(); return; }
    if (e.key === 'g' || e.key === 'G')                     { e.preventDefault(); actions.editTags();       return; }
    if (e.key === 'ArrowDown')                              { e.preventDefault(); actions.moveDown();       return; }
    if (e.key === 'ArrowUp')                                { e.preventDefault(); actions.moveUp();         return; }
    if (e.key === 'Enter')                                  { e.preventDefault(); actions.commit();         return; }
    if (e.key === 'a' || e.key === 'A')                     { e.preventDefault(); actions.addToPlaylist();      return; }
    if (e.key === 'c' || e.key === 'C')                     { e.preventDefault(); actions.addToCrate();         return; }
    if (e.key === 'Delete' || e.key === 'Backspace')        { e.preventDefault(); actions.removeFromPlaylist(); return; }
    if (e.key === 'd' || e.key === 'D')                     { e.preventDefault(); actions.toggleDeck();     return; }
    if (e.key === '+' || e.key === '=')                     { e.preventDefault(); actions.zoomIn();         return; }
    if (e.key === '-')                                      { e.preventDefault(); actions.zoomOut();        return; }
    // e.code, so ⇧1 (which types "!") still means pad A, exactly at the playhead.
    const pad = /^Digit([1-8])$/.exec(e.code);
    if (pad)                                                { e.preventDefault(); actions.hotCue(Number(pad[1]) - 1, e.shiftKey); return; }
    if (e.key === 'm' || e.key === 'M')                     { e.preventDefault(); actions.addMemoryCue(e.shiftKey); return; }
    if (e.key === ',' || e.key === '.' || e.key === '<' || e.key === '>') {
      e.preventDefault();
      actions.nudgeGrid(e.key === ',' ? -1 : e.key === '.' ? 1 : e.key === '<' ? -10 : 10);
      return;
    }
    if (e.key === '?')                                      { e.preventDefault(); actions.toggleShortcuts(); return; }
  }

  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
