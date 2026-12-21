# Anonymous usage numbers (BOO-243)

## Why

Booth is about to reach DJs other than its author. Product decisions (what to
build next, what to make faster, which sources matter) are guesses today. A
weekly anonymous summary from each copy that agrees to send one turns them into
evidence: how big libraries are, which sources people connect, how much lands in
"needs attention", how analysis is set up, and how long the slow jobs take.

## Goals

- Each consenting copy sends one short summary a week to a receiver Luke runs.
- Luke can see, across copies and over time: library size, sources connected,
  attention items raised, analysis settings, and how long analysis, backups and
  Booth Cloud uploads take.
- Someone deciding whether to share can see the exact report before and after
  saying yes.

## Non-goals

- Step-by-step product analytics, such as where someone abandons the first run.
  Deliberately left for later. It would need the question moved to the start of
  the first run, since people who quit never reach the end.
- Crash or error reporting.
- Any third-party analytics product.
- Dashboards beyond what Luke needs to read the numbers.

## Anti-goals (a failure even if it works)

- Anything that could name a person, a track, a release, an artist, a playlist,
  a folder or a file path leaves the Mac.
- Sending anything before someone has said yes, or after they say no.
- The consent question feeling slipped in or nagging: asked once, never again
  unless the person changes it in Settings.
- The report changing silently: whatever "see what's sent" shows is byte for
  byte what goes up.

## Constraints

- The README promises "nothing leaves your computer except Discogs API calls".
  It must be updated in the same change to say what's sent and that it's
  optional. (The landing page makes no such claim.)
- A handful of users means "anonymous" is thin: library size plus sources could
  point at a friend. Hence the random id, the rounding and the fixed fields
  below.
- Published releases build without Booth Cloud, and only published releases
  send, so nothing about Booth Cloud would ever arrive today. The report leaves
  Booth Cloud out until it ships (see the report below).
- The repo is public. The receiver's code can live in it, but its address, its
  admin token and the data never go in it.

## Approaches considered

- **A. A weekly summary to a small receiver of our own. Chosen.** The literal
  report can be shown to the person, no third party sees anything, and Luke can
  follow one library over time.
- **B. The same summary to a hosted analytics product.** Ready-made charts and
  nothing to run, but a third party sees reports and IP addresses, which is
  harder to explain in the consent question, and those tools are built for
  clicks rather than library snapshots.
- **C. Live events to a hosted product.** Richest detail, but the most intrusive
  and hardest to show honestly, and more than this list needs.

Luke picked A. Live first-run moments were discussed as an add-on and set
aside for now (see Non-goals).

## What the person sees

**The question, once, at the end of the first run** (on the "coming in" screen,
next to Continue, or as a step right after it):

> Help shape booth: send an anonymous summary of your library's numbers once a
> week. No names, titles or file paths, ever. **See exactly what's sent**
> [Yes] [No thanks]

Neither answer is pre-chosen; Continue works either way, and not answering
counts as no. People already past the first run (`existing` or `done`) get the
same question once, as a dismissible note at the top of Browse. Today those
people never see first-visit notes at all, so this one is the deliberate
exception. The answer is saved in the settings file.

**In Settings**, one quiet switch, out of the way and with no card of its own:
"Send anonymous usage numbers", with "See what's sent" beside it showing the
next report exactly. It's there because a yes has to be as easy to take back
as it was to give (GDPR, and plain fairness). Turning it off stops sending at
once and makes a single best-effort request to the receiver to delete what
that copy sent; the id is then forgotten. A request that doesn't get through
isn't retried: anyone who asks can have their data removed by hand.

## The report

One JSON document a week, built on the Mac, shown verbatim in "see what's sent":

- **Identity:** a random id made when the person says yes (not derived from
  anything on the Mac; a new one if they turn it off and on again), booth
  version, macOS version, Apple silicon or Intel, the week it covers.
- **Library:** tracks, releases and playlists, rounded to two significant
  figures (4,180 → 4,200); how many tracks are backed by a file; how much is
  managed by booth versus left where it was.
- **Sources:** which are connected (iTunes, folders and how many, Discogs,
  rekordbox, Bandcamp) and when each last synced, as "within a day / week /
  month / longer".
- **Needs attention:** open items per kind, and how many were raised and
  settled during the week. (Booth keeps settled and cleared items, so these
  can be counted.)
- **Analysis:** the settings (on request or whole library, normal or fast,
  battery override), files analysed this week, and the typical and slowest
  time per file. Booth doesn't record how long analysis takes today, so this
  is a new measurement.
- **Backups:** how many folder destinations; for runs this week, how long
  each took and how much it moved, in rough buckets. A Booth Cloud backup is
  just another destination, so once Cloud ships its runs land here with a
  kind marker and need no section of their own.
- **Booth Cloud:** left out until Cloud is in published releases. Its live sync
  has no runs to time, so if it's wanted later it needs its own measurement.
- **Sticks:** how many sticks, syncs this week, how long each took and how
  many tracks it wrote, in buckets. Booth keeps only each stick's last sync
  today, so this needs a second new measurement: a record of every stick sync
  with its start, finish and outcome (useful in its own right for a sync
  history later).

No names, titles, paths, error messages, Discogs usernames or free text of any
kind. The fields are a fixed list in code; adding one is a code change.

## Sending

- At most once a week, when booth is running and online; a missed week just
  goes out next time with what it has. Nothing is queued up across weeks.
- Only from published releases. Dev, sandbox and local builds build the report
  (so "see what's sent" works) but never send it, so Luke's testing doesn't
  pollute the numbers. (A flag can override this for testing against a local
  receiver.)
- A failed send is dropped silently and retried the next day; it never shows
  an error to the person.

## The receiver

Part of Booth Cloud (Luke's call, 2026-12-21; it was first built as a separate
service). Booth Cloud is planned as one shared service with user accounts, not
one server per person, so a second service for everyone would only be more to
run. Usage numbers belong to that service and never to an account: reports
arrive without signing in, are kept in a database of their own, and are never
matched to who sent them.

- Accepts a report (checked against the fixed shape, size-capped) and keeps
  every report, so a library can be followed over time.
- Accepts "delete everything for this id".
- Stores no IP address and logs nothing a client sends; rate-limited by
  address in memory only.
- Luke reads the numbers through a single page behind an admin token, showing
  the latest report per copy and a few totals, plus SQLite queries for
  anything deeper.

## Calls made by the designer (Luke can overturn any)

- Weekly, not daily: enough for trends, less to explain.
- Rounding and buckets as above, not exact numbers.
- The receiver keeps history, not just the latest report.
- Release builds only send.
- No Booth Cloud section yet; Cloud backups will count as backups.
- Turning sharing off sends one delete request and doesn't retry (Luke's
  choice: simpler, and manual removal covers the rest).
- The receiver is deployed with Booth Cloud; its address is baked into release
  builds at build time and must keep working for as long as they're installed.

## Left to the builder

- Exact bucket edges and rounding helpers.
- Where in the first run the question sits, within "at the end, before
  Browse".
- How analysis time is measured (per file in the worker is the obvious place).
- The admin page's layout.
- Reading the macOS version and booth version in the desktop shell.
