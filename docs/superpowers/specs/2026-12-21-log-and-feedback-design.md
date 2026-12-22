# A local log and Send feedback (BOO-353)

## Why

The first DJs outside this Mac are about to use booth. When something goes
wrong for one of them, their message should be enough to find the cause without
writing back for more. BOO-352 is the case study: analysis stopped, nothing
crashed, and the error was swallowed, so all anyone could have said was
"analysis stopped".

## Goals

- A small log on the Mac that explains crashes, errors and stalls.
- A way to send a message with that log and the app's state attached, after
  reading exactly what goes out.

## Non-goals

- Automatic crash reports. GlitchTip's hosted tier is an option once there are
  too many reports to read by hand.
- A record of what people do in the app.

## Anti-goals (a failure even if it works)

- The log growing without limit, or logging slowing or crashing booth.
- An artist, track, playlist, folder or person's name in the log or a ticket.
- Anything sent without a click, or anything sent that wasn't on screen.

## Approaches

- **An off-the-shelf tool** (Sentry, GlitchTip, a feedback widget): ruled out.
  None suits a desktop app whose promise is that the preview is what's sent.
- **Receiver: extend `usage/`** (picked) or a separate service. Extending is one
  Fly app, one address and one secret, and nothing is deployed yet to break. A
  separate service keeps free text fully apart from the numbers and fails
  independently, for twice the set-up.
- **Ticket per message in Linear** (picked) or a private page on the receiver.
  The page keeps Linear cleaner but means storing people's words on our server
  and one more place to look.

> **Changed 2026-12-21, confirmed by Luke:** feedback goes through Booth Cloud,
> as a `cloud/feedback/` route beside `cloud/usage/`. The separate usage
> receiver (`usage/`) this was first agreed for is gone (cdcf91e). Below, "the
> receiver" means Booth Cloud, and the address is `/feedback/v1/message`. Like
> usage numbers, a message arrives without signing in and is never matched to an
> account. The Linear key sits on the server that holds people's accounts and
> backups, so it must be able to do as little as Linear allows: ideally only
> create issues in this team.
>
> **What Linear allows, checked 2026-12-21 while building it.** A key can be
> limited to one team and to "Create and update issues", but not to creating
> only: a stolen one could also change tickets in this team, and nothing else.
> A description holds about 250,000 characters by others' reports (Linear
> doesn't document it), so the log's 64 KB fits. A ticket's id can be chosen, which
> makes a retry safe; what Linear answers to an id it already has isn't
> documented, so after a failed create the receiver looks the ticket up. The
> steps to try that for real are in `cloud/DEPLOY.md`.

## 1. The log

**Where.** `logs/booth.log` beside the database, and `logs/booth.old.log`. The
desktop app's main process starts it before the server, so both write to the
one file. `bun dev` uses `booth-dev.log`, so it never shares a file with the app.

**What.** Everything the server and the desktop process print to the console
(there were about 100 useful messages already), plus: start and quit, uncaught
errors, errors in the page, the analysis workers' own errors, why a file or a
sync failed, progress every five minutes while a job runs, and stalls. A start
with no quit before it is noted as such: a crash, a force quit or the Mac
going off.

**Size: 2 MB on disk is a hard ceiling.**
- Two files, 1 MB each. Checked before every write, against the file's real
  size: a line that would pass the limit moves the file over the old one first.
- A line is cut at 4 KB.
- Loops are slowed: lines that differ only in their numbers and ids count as
  the same, and ten of those in ten minutes are written, then only how many
  more there were. All lines together stop at 300 in ten minutes, noted the same way.
- Nothing is queued in memory: a line is written at once or dropped. That also
  means the last line before a crash is there.
- A failed write (full disk, folder not writable) is dropped and tried again a
  minute later. Logging never throws into booth.
- A file found over the limit is cut to its last 1 MB.

**Stalls.** Once a minute a watcher looks at each background job: analysis,
syncs, managing files, backups, stick syncs, the rekordbox import. Work waiting
with nothing moved for ten minutes is noted, again each hour, and once when it
moves. Jobs waiting for the person (picking versions for a stick) don't count.
Time asleep doesn't either.

**Scrubbing, before a line reaches the file:**
- Paths become their file type only (`<mp3 path>`). Booth's own code paths stay,
  shortened, since a stack trace is useless without them.
- Web addresses keep a well-known site's name (`discogs.com`), never a
  subdomain or a path; any other becomes `<site>`.
- Emails, long keys and anything in quotes are removed. Text in objects is
  removed apart from a few fixed words such as a state.
- File names outside a path are removed up to the last `: ` before them.

Log lines should name things by id, not by name; quotes round a name are the
safety net.

## 2. Send feedback

**Where.** Help → Send Feedback… in the Mac's menu bar, and the bottom of
Settings. No title-bar icon: permanent space for something rarely used.

**The dialog.** What happened (required); an optional email or handle for a
reply, never remembered; a tick, on by default, for the log and state; the full
text of what will be sent, updating as they type; Copy and Send. If sending
fails, the message stays. Copy covers builds that can't send.

**The preview is the payload.** One function builds the text; the preview shows
that string and Send posts it, built once when the dialog opens apart from what
the person types. The log can't change between reading and sending.

**State.** Booth and macOS versions, chip, desktop app or not, how long it has
run, rounded library sizes, connected sources and when each last synced, what
analysis is doing, jobs running, counts in Needs attention. Never the
usage-numbers id, and feedback works whatever the answer to usage numbers was.

**A second scrub** removes the library's own artist, title, playlist and stick
names from the log. Very short and single everyday words can slip through, since
removing those would blank ordinary text. What the person types is left alone.

**The log's share** is the newest 64 KB, or less if Linear's limit on a
ticket is lower.

**The receiver** takes `POST /feedback/v1/message` in `cloud/feedback/`, checks the shape, opens
a Linear ticket and answers yes only once it exists. It keeps no copy and logs
no content. The ticket goes to Triage with a Feedback label, outside the
backlog. The feedback's random id makes a retry the same ticket, not a second
one. Limits: a few an hour per network, 50 a day in all; past them the person is
told it didn't send. The person's text can't mention people or break out of its
block in the ticket.

**Which builds send:** published releases only, to the address usage numbers
use. `BOOTH_USAGE_TEST_URL` works for trying it out.

**For Luke to set up:** a Linear key, limited to creating issues in this team if
Linear allows that, as a secret on the receiver; Triage switched on for the team.

## Milestones

1. The log, with `verify-log.ts` (size, loops, failing disk, scrubbing) and
   `verify-log-watch.ts` (stalls).
2. Send feedback, with checks that the preview equals the payload and that the
   receiver's limits hold.
