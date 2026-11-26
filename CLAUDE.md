# Booth

Domain, architecture and house style: `docs/CONTEXT.md`.

## Linear is the source of truth for work

Planned work, what's in flight and what's next all live in Linear: workspace **booth**, team **BOO**. Anyone should be able to open a project and know where things stand without reading the git log. Keep it current as you work, in the same turn as the change it reflects, not as a cleanup at the end.

Check the workspace before writing: the Linear connection can default to a different workspace (`get_workspace` should say `booth`).

**Projects** are units of work (e.g. "Sync to stick"). A ticket belongs to the project it serves. When older tickets turn out to cover the same ground as a current project, move them into it, not leave two projects tracking one thing.

**Tickets**
- Move a ticket to In Progress when you start it and to Done when it lands, with a short comment saying what was done and naming the commit or milestone. A ticket fully covered by other work gets closed with a pointer to that work.
- When a ticket is partly done, rewrite its description to what's left. Split leftovers that don't belong in it into their own tickets, and link them.
- File follow-ups as short tickets as they come up: what and why, in a few lines. Don't over-plan them.
- If two tickets describe the same thing, mark one a duplicate of the other.
- A check that needs hardware or the user (e.g. trying a stick on the XDJ) is a ticket too, so it doesn't get lost.

**Project status updates**: post one when a milestone lands or at the end of a working session that moved the project. A few plain sentences: what's done, what's next, what's risky. Set health honestly (on track / at risk / off track). Edit the day's update rather than posting a second one the same day.

**Writing style**: plain language, short. Say what changed for the user or the project, not which functions moved. Code detail belongs in commits and `docs/CONTEXT.md`, not in Linear.

**Before ending a session**, check: tickets you touched are in the right state, new follow-ups are filed, and the project's latest status update is still true.
