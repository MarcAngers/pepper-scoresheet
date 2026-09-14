# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A scorekeeper and analytics web app for the card game **Pepper**. The production app
does **not** run from this repo — it runs on **Google Apps Script (GAS)** with a Google
Sheet as its database. This repository is the development source / version-controlled
copy. There is no build, test, or lint tooling; deployment is manual copy-paste into the
GAS editor.

## Critical deployment constraint

On the GAS side, the HTML, CSS, and JavaScript of the scorekeeper UI must all live in a
**single file named `index.html`** (GAS serves it via `HtmlService.createTemplateFromFile('index')`).

This repo splits that single file apart for readability and git history:
- [templates/host-index.html](templates/host-index.html) — the scorekeeper UI markup (the real app's `index.html` body)
- [static/script.js](static/script.js) — the client logic (jQuery)
- [static/styles.css](static/styles.css) — the styling

When deploying, these three are combined into one `index.html` in the GAS project. When
editing, keep that recombination in mind: `host-index.html` references `../static/script.js`
and `../static/styles.css` only so it renders during local Flask preview — those `<link>`/`<script>`
tags become inlined `<style>`/`<script>` blocks in the deployed GAS file.

[google-apps-script.js](google-apps-script.js) is the GAS **backend** (`Code.gs`). The header
comment says it best: it is copied here **for git history only and serves no function in this repo.**
Edits here must be manually pasted into the GAS editor to take effect.

## The two HTML files are different things

- [templates/index.html](templates/index.html) — a static **wrapper page** hosted publicly (e.g. GitHub Pages / S3) to give the app a clean shareable URL. It embeds the deployed GAS web app in a full-screen `<iframe>` (relying on the backend's `XFrameOptionsMode.ALLOWALL`), which keeps users on the custom URL and hides Google's "created by a Google Apps Script user" banner. It is what [app.py](app.py) serves. Caveat: the app's `localStorage` runs in the iframe's partitioned storage, which Safari/iOS may purge after ~7 days idle — revert to a plain redirect if that's a problem.
- [templates/host-index.html](templates/host-index.html) — the actual scorekeeper UI source.

[app.py](app.py) is a minimal Flask server (`flask run` / `python app.py`) used only for
local preview of the redirect page. It is not the application runtime.

## Architecture

**Client (`static/script.js`)** — Single-page, all state in module-level globals
(`teamLeft`/Red, `teamRight`/Black, `rowCount`, etc.). No framework; jQuery + Bootstrap 5 modals.
- Game state auto-persists to `localStorage` under key `pepper_game_v1` after every mutation via `saveState()`; `checkForSavedGame()`/`resumeSavedGame()` restore an unfinished game on load. Two other `localStorage` keys: `pepper_identity_v1` (this device's player name — the "who am I" identity) and `pepper_coplay_v1` (cached co-play stats for that identity).
- Talks to the GAS backend through the `google.script.run` bridge (available only when served by GAS): `getPlayersFromSheet`, `addNewPlayerToSheet`, `saveGameData`, `getCoPlayStats`. All bridge calls are guarded by `gasAvailable()` so the UI degrades gracefully (alphabetical list, no identity sync) in local preview or before the backend is deployed.
- **Identity & player sorting**: on load the client resolves a device identity; the player-selection modal is searchable and sorted by `getCoPlayStats` (games shared with the current user, recency as tiebreaker, never-played-with at the bottom). The identity is auto-added to Team Red for a fresh game (editable; skipped on resume).
- Rows are added dynamically; `updateAllScores()` recalculates the running score after every result and decides whether to auto-append the next round or surface the upload button.

**Server (`google-apps-script.js`)** — `doGet` serves the UI (and a JSON `?action=getPlayers`/`addPlayer` API used by a companion "Pepper Online" game); `doPost` accepts a finished-game payload. `saveGameData()` is the engine: it fans a game's JSON into three sheets — `GameHistory` (raw archive), `MasterStats` (per-player cumulative stats), `Relationships` (per-pair partner/opponent records). New sheets and players are auto-created on first use.

## Domain rules baked into the code (don't break these)

These rules live in both client scoring and server stats and must stay consistent:

- **Teams**: exactly two teams, equal size, 2–3 players each (4- or 6-player games). `teamLeft` is always Red, `teamRight` is always Black.
- **Bids**: `3`–`8` (`2` is also allowed in 6-player games), plus `Small Pepper` (=12 pts, treated as 8 tricks) and `Big Pepper` (=24 pts). `No Trump` is only selectable on bids ≥6; `Ladies` only on bids ≥7 (see `updateRowVisuals`).
- **Scoring** (`updateAllScores`): a made numeric bid gives the bidding team `tricks` and the opponent `8 - tricks`. A scuppled bid penalizes the bidder by the bid value and gives the opponent `8 - tricks`. Pepper bids score/penalize the flat 12/24.
- **Agency / winning**: a game ends only when a team reaches ≥50 points **and had agency** on the deciding round — i.e. that team either made its own bid or scuppled the enemy's bid. The upload button appears only then.
- **Dealer rotation** (`recalcDealers`): the first 2 rounds (4-player) or 4 rounds (6-player) are manually selected and must alternate teams; subsequent dealers are auto-filled from the established rotation order.
