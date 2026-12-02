# Landing page ideas (parked 2026-11-02, signal chain added 2026-11-22)

Three self-contained mockups for replacing the current `site/` page. Open any of the HTML files directly in a browser. None is wired into the site.

## Bento grid (`bento-grid.html`)

Edge-to-edge grid of feature tiles with hairline dividers. The first screen is exactly one viewport tall, so every tile is whole at the fold; the rest sit below as square tiles. Clicking a tile flips it to a two-line description.

Earlier rounds tried each tile as a record sleeve with catalog numbers, tracklists and barcodes on the back. Too playful; dropped in favour of the app's own graphite palette and system font.

## Record crate (`record-crate.html`)

Scroll-driven 3D crate. The front sleeve sits pulled up out of the crate; scrolling holds it, then swings it left and past the viewer's shoulder while the next one rises. The headline and download button stay fixed on the left, with a caption for the current feature beneath.

Open questions: scroll-driven vs. autoplay; whether the outgoing sleeve crossing the headline is too much; only still frames at 1440×900 were checked, never the motion itself or phone widths.

## Signal chain (`signal-chain.html`)

booth as the simple middle of a complex-simple-complex picture. Sources plug in on the left (Discogs, Bandcamp, rekordbox, music files), booth sits in the middle like a mixer, and outputs come out the right (on your phone, soon; stars, notes and vetting; smart playlists; CDJ export), all joined by hairline cables. One sample record plays through it on a loop: the vinyl and the FLAC arrive as two rows and merge into one entry, then the outputs react (tracks get starred, the unvetted count drops, a smart playlist grows, the USB bar fills).

Headline: "Your collection *used to* live in five places. Now it lives in booth." with "used to" underlined in a hand-drawn stroke. Styled minimal, after Cargo and Are.na: black and white with the lavender accent kept for the underline, the signal pulses and source tags, square hairline boxes, regular-weight Helvetica. Follows light and dark mode. Stacks vertically on phones.

Deliberately plays down "club-ready"; that's only part of the audience. Leans on phone access, vetting and smart playlists instead.

Open questions: the headline says five places but the diagram shows four sources; smart playlist rules can only filter on genre, style and starred today, so don't show BPM or key rules until they exist; light mode departs from the app's graphite palette; on phones it autoplays rather than being tied to scroll.

## All

- The bento grid and record crate still mark "Export to CDJs" as coming. It has shipped since (sync to stick), so drop that label if either is used; the signal chain already shows it as live.
- Install steps would stay as on the current page.
