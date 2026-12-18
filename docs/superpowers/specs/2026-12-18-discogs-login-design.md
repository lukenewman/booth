# Log in with Discogs (replacing the personal access token)

Short design. Status: approved scope, not built.

## Why

Connecting Discogs today means visiting the Discogs developer settings, generating a personal access token, and pasting it into Booth. That is the most technical step in the first run, and the first DJs trying Booth hit it before they see anything. A "Log in with Discogs" button replaces it with a click and an approval on discogs.com.

## Goals

- Connecting Discogs is one button, in the first run and in Settings' Discogs window.
- After approving, Booth says "Connected as <username>" and starts the Discogs sync, as a pasted token does today.
- The personal access token path is removed entirely: no paste field, no token instructions, no drawn picture of the Discogs token page.

## Non-goals

- Booth Cloud's Discogs access. It keeps its own server-side token for now; connecting the phone through the Mac's login is separate work.
- Any server of ours in the middle of the login or of Discogs calls (see Approaches).

## Anti-goals

- The app's Discogs secret ending up in the public repo.
- A connected user getting stuck without a clear way back in when Discogs stops accepting the login.

## Constraints

- Discogs only offers OAuth 1.0a. Every API request is signed with the app's consumer secret as well as the user's token secret, not just the sign-in.
- Discogs rate-limits by source IP (60 a minute authenticated).
- The repo is public. The consumer key and secret are injected at build time from a GitHub secret into the desktop app and the Intel zip, never committed.
- Booth already runs a local web server (port 4747 upward), so Discogs can redirect straight back to it after approval.
- Discogs access tokens don't expire; they stop working only if the user revokes the app on discogs.com.

## Approaches

1. **Consumer secret ships inside the app** (picked). The desktop does the whole flow itself: get a request token, open Discogs's authorize page, receive the verifier on Booth's local callback, swap it for an access token and secret, save those to the settings file. Trade-off: anyone determined can pull the secret out of the app. That is normal for desktop Discogs clients, and per-user tokens still bound what a leaked secret can do. Worth reading alongside BOO-128 (Discogs API terms).
2. **A broker server holds the secret.** Rejected: OAuth 1.0a needs the secret on every request, so all Discogs traffic would have to go through our server, and every user would share its IP's rate limit.
3. **Keep token pasting as a hidden fallback.** Rejected by Luke: remove it entirely.

## Design

- **Connect.** The button opens Discogs's approval page in the user's default browser (they're likely already logged in there), not inside the Booth window. Booth's screen waits with "Approve Booth on Discogs, then come back here", and a way to cancel or try again.
- **Return.** Discogs redirects to Booth's local server. That page tells the user they can close the tab, and the Booth window moves on to "Connected as <username>" and the sync.
- **Stored.** Access token and token secret replace the old token in the settings file; same rules as today against anything being injected into that file.
- **Refused login.** The "Discogs stopped accepting the key" state becomes "Log in to Discogs again", with the same button.
- **Disconnect** forgets the token and secret.
- **Existing tokens** (Luke's call to settle, proposed here): token auth is removed from the code, so anyone with a saved personal token sees "Log in to Discogs again" once after updating. Only a handful of people are affected, and it avoids keeping two ways of signing requests.
- **Running from source:** `bun dev` reads the consumer key and secret from `.env`; a developer registers their own Discogs app for it. The example env file documents this.
- **Dev states and the first-run gallery** swap the token screens (checking, malformed, rejected) for the login ones (waiting, refused or cancelled, connected).

## Left to the builder

- Where the waiting screen polls or listens for the callback finishing.
- Callback route naming, and handling a stale or replayed verifier.
- Copy wording, within the first-run copy style (BOO-205).
- Updating the Discogs connect section of `docs/CONTEXT.md`.
