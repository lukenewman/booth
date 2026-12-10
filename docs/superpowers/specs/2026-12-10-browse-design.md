# Browse: one place to look through everything, with Discogs a click away

Tickets: BOO-270, folding in BOO-104 and BOO-253. Intake's redesign stays in BOO-190.

## Why

The first tester asked why Discogs had its own section in the rail. Adding a record lives under "Add → Discogs", apart from the library, so checking "do I already have this?" and "add it" are two places.

The workflow this is for: going through the shelf, record in hand, not sure whether it's in the Discogs collection yet. Search it once. Either it's in the library and you're done, or one click brings up the Discogs pressings to add it.

The tester also read "Your library" as the music, when it is sources, backups, analysis and storage (BOO-253).

## Goals

- The rail's "Library" section becomes **Browse**: All and Starred.
- A **Vinyl / Digital** filter on Browse.
- A **"Search Discogs for '…'"** row at the end of Browse search results; pressing it loads the Discogs results under the library matches. This replaces Add → Discogs.
- Unvetted and Untagged move to a new **Intake** rail section, unchanged inside.
- Needs attention leaves the rail; it lives on the Settings page only.
- "Your library" is renamed **Settings**.

## Non-goals

- Redesigning vetting (daily picks, mark all vetted, vetted with nothing kept): BOO-190.
- Telling iTunes, folder and recording tracks apart. Vinyl vs digital is all the filter needs.
- New Discogs search behaviour: results stay vinyl-only and grouped by master, with drill-down, runout filter and pressing notes as today.

## Anti-goals

- **Discogs is never searched automatically while typing**, not even when the library finds nothing: it would run into Discogs' rate limits. Only the button (or a scan) searches it.
- Nothing that breaks saved links, smart playlists or URL state for the sake of renaming internals.

## Approaches

1. **Rearrange existing pieces (chosen).** Browse is today's library list relabelled, plus the format filter. The Add → Discogs search, its result rows, add/undo and the "already in your collection" mark are reused as a second block under the library matches. Old Add → Discogs links redirect into Browse.
2. **Rename internals to "browse" throughout** (nav ids, URLs, state). Rejected: churn nobody sees, and it risks breaking deep links and saved state.
3. **A new combined search screen.** Rejected: duplicates the Discogs result handling (master grouping, add/undo, pressing notes) that already works.

## The design

### Rail

```
Settings                      ← was "Your library" (attention / backup badges stay)
BROWSE                        ← was "Library"
  All         5,123
  Starred       214
INTAKE                        ← new
  Unvetted    1,170
  Untagged      412
PLAYLISTS / GIGS / STICKS     ← unchanged
                              ← "Add → Discogs" gone
```

- Needs attention is no longer a rail item. The Settings page's Needs attention card already opens the list; while that list is open the Settings rail item shows as current.
- Internals keep their names: Settings is still the hub, Browse and Intake items are still library items. Only labels and grouping change.
- Rename copy everywhere "Your library" appears for the hub: rail, page title, shortcut overlay, empty states, first-run text.

### Vinyl / Digital filter

```
[ Search…              ]  [ Vinyl ✓ ][ Digital ✓ ]   scan
```

- Two toggles, both on by default. Either can be turned off; turning off the last one on is refused (the list never goes empty by filter).
- **Vinyl** = in the Discogs collection. **Digital** = Booth has its files. A record that is both (62 today) shows under either.
- For tracks: a track counts as vinyl if it comes from a Discogs release, digital if it has a local file.
- Shows on Browse → All and Starred. Lives in the URL like the other lenses, omitted when both are on.
- Rail counts stay totals; they don't follow the filter (my call: the rail shows how much there is, the filter is a view).
- **Builder's call:** whether "save as smart playlist" carries the format filter into the rule. Carry it if the rule format takes it cleanly; otherwise leave it out and note it.

### Searching Discogs from Browse (BOO-104)

```
  Moodymann – Silentintroduction        ● vinyl
  …library matches…
  ─────────────────────────────────────────────
  🔍 Search Discogs for "silentintroduction"      ⌘↩
```

- The row shows on Browse → All whenever the search box has text, whether the library found 0 matches or 20. Not on Starred, Intake, playlists.
- Pressing it (or ⌘↩ in the search box) runs one Discogs search and shows the results as a block under the library matches, headed "On Discogs". Library matches stay visible above.
- Results behave exactly as Add → Discogs results do today: master grouping and drill-down, runout filter, detail pane from the search hit, Add to collection / undo, ✓ on records already in the collection.
- Editing the search text again collapses the block back to the row; no new Discogs call until the button is pressed again.
- In the grid view the Discogs block shows as a list under the grid, as Add → Discogs results do today (builder may do better).
- Discogs results are releases. Pressing the row from the tracks or artists lens switches to the releases lens.
- Discogs not connected: the row reads "Connect Discogs to search it" and opens Settings.
- Keyboard: arrow navigation runs through both blocks. Actions meant for library rows (add to playlist, add to crate, drag onto a playlist) don't apply to Discogs rows.

### Scanner

A barcode scan fills the search box, searches the library and runs the Discogs search straight away (a barcode matches a pressing, so you almost always want those results). One Discogs call per scan, as today.

### Old links

A link or saved state pointing at Add → Discogs opens Browse → All with the same search text and the Discogs block loaded (it was a Discogs search, so this is the one case that searches on arrival).

### Phone

- The Add tab goes. The Search tab gains the "Search Discogs" row and the Scan button.
- The Library tab's filter strip drops Unvetted (and anything else that moved to Intake) only if it reads oddly without the desktop grouping. **Builder's call;** default is to leave the strip as is.

## Constraints

- Discogs rate limits: one call per button press or scan, never per keystroke.
- The repo is public: no library contents in tests or docs.
- Saved URLs with today's nav values (library items, hub, add) must keep working.

## Left to the builder

- Where the Discogs block's state lives and how the detail pane picks between a library row and a Discogs hit.
- The query change for the format filter.
- Exact wording of the "On Discogs" heading and the row.
- Updating the context doc's rail, search, URL state and hub sections.
