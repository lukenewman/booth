# Download window: drag to Applications (BOO-281)

## Why

The first test DJ opened booth straight from the download window. Booth's installer unpacked the app, then failed with "Installation failed": it replaces itself with the real app, and the download is read-only. It worked once they dragged booth into Applications. Electrobun builds the download (.dmg) with a plain window and no hint of what to do.

## Goal

A new DJ opening the download sees, without reading anything else, that booth goes onto Applications, and what macOS will ask the first time they open it.

- Non-goals: changing Electrobun's installer or its "Installation failed" wording; removing the Open Anyway step (that's notarization, BOO-282).
- Anti-goals: a window that reads badly in Light or Dark mode; anything that changes the app's signature or the update files installed copies fetch.

## Design (option B, chosen from mockups)

- Window about 600×400, warm off-white background (#f4f1ea), no heading.
- booth's icon on the left, Applications on the right, at the same height; Finder draws their names.
- One curved purple arrow (#7c62d6) from booth to Applications.
- Under them, a two-line note in muted text: "Then open booth from Applications. The first time, macOS asks you to allow it:" and, darker, "System Settings → Privacy & Security → Open Anyway".
- Sharp on Retina screens (1x and 2x background).

## Approaches

- **dmgbuild** (chosen): a Python tool that writes the background, icon positions and window size straight into a new .dmg, without driving Finder. Runs reliably on GitHub's build machines.
- create-dmg: scripts Finder to lay out the window; known to be flaky on headless build machines.
- A hand-made window layout kept in the repo: fragile across macOS versions, and a binary file to maintain.

## How it fits

- The release build rebuilds the .dmg after Electrobun finishes and before it's renamed and uploaded: it takes the already-signed booth.app out of Electrobun's .dmg and packs it with dmgbuild. The app inside is untouched, so its signature holds. The update files are untouched.
- Local builds (`desktop/build.sh` off CI) get the same window, so it can be checked by opening the .dmg.
- When notarization lands (BOO-282), signing and notarizing the .dmg comes after this step.

## Left to the builder

- How the background is made: an SVG source in the repo rendered to 1x/2x PNG at build time, or committed renders; either is fine. Look at any committed image before pushing (public repo).
- Exact icon size, positions and note wording within the design above.
- How dmgbuild gets installed on the build machine (pinned version).
