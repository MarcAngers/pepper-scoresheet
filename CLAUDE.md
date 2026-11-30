# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A scorekeeper and analytics web app for the card game **Pepper**. The production app
does **not** run from this repo — it runs on **Google Apps Script (GAS)** with a Google
Sheet as its database. This repository is the development source / version-controlled
copy. There is no build, test, or lint tooling; deployment is manual copy-paste into the
GAS editor.

## Critical deployment constraint

On the GAS side, each **page** of the app must live in a single HTML file containing its
own HTML, CSS, and JavaScript. There are two pages, and `doGet` picks between them:

| GAS file | Served when | Built in this repo from |
|---|---|---|
| `index.html` | default (`HtmlService.createTemplateFromFile('index')`) | [templates/host-index.html](templates/host-index.html) + [static/script.js](static/script.js) + [static/styles.css](static/styles.css) |
| `stats.html` | `?page=stats` | [templates/host-stats.html](templates/host-stats.html) + [static/stats.js](static/stats.js) + [static/stats.css](static/stats.css) |

When deploying, each row is combined into one file in the GAS project. When editing, keep
that recombination in mind: the host templates reference `../static/...` only so they render
during local Flask preview — those `<link>`/`<script>` tags become inlined `<style>`/`<script>`
blocks in the deployed GAS files.

Two things the recombine must preserve:
- **`stats.css` is deliberately loaded *after* Bootstrap** in `host-stats.html`; its rules are
  meant to win the cascade. Inline it in that same position.
- The host templates carry **no viewport meta tag** — `doGet` adds it with `addMetaTag`.
  (`app.py` injects one for preview only, so the phone layout can be checked locally.)

[google-apps-script.js](google-apps-script.js) is the GAS **backend** (`Code.gs`). The header
comment says it best: it is copied here **for git history only and serves no function in this repo.**
Edits here must be manually pasted into the GAS editor to take effect.

## The two HTML files are different things

- [templates/index.html](templates/index.html) — a static **wrapper page** hosted publicly (e.g. GitHub Pages / S3) to give the app a clean shareable URL. It embeds the deployed GAS web app in a full-screen `<iframe>` (relying on the backend's `XFrameOptionsMode.ALLOWALL`), which keeps users on the custom URL and hides Google's "created by a Google Apps Script user" banner. It is what [app.py](app.py) serves. Caveat: the app's `localStorage` runs in the iframe's partitioned storage, which Safari/iOS may purge after ~7 days idle — revert to a plain redirect if that's a problem.
- [templates/host-index.html](templates/host-index.html) — the actual scorekeeper UI source.

[app.py](app.py) is a minimal Flask server (`flask run` / `python app.py`) used only for
local preview. It is not the application runtime. Routes: `/` the wrapper page, `/dev` the
scorekeeper, `/dev/stats` (or `/dev?page=stats`, mirroring `doGet`) the stats dashboard, and
`/dev-data/stats.json`, which replays the `db snapshot*` CSVs in the same shape the backend's
`getStatsData` returns — so the dashboard previews against real production numbers offline.
[static/dev-mock.js](static/dev-mock.js) mocks the `google.script.run` bridge for both pages.

Two preview-only behaviours exist so that localhost always shows *this checkout*: `/`
rewrites the wrapper's `<iframe src>` to `/dev` (the committed template points at the
deployed GAS app, which would show whatever is live, not local edits — use `/?live=1`
to frame the real deployment), and every response is sent `Cache-Control: no-store`,
since a browser-cached `script.js` looks exactly like an edit that didn't take.

## Architecture

**Client (`static/script.js`)** — Single-page, all state in module-level globals
(`teamLeft`/Red, `teamRight`/Black, `rowCount`, etc.). No framework; jQuery + Bootstrap 5 modals.
- Game state auto-persists to `localStorage` under key `pepper_game_v1` after every mutation via `saveState()`; `checkForSavedGame()`/`resumeSavedGame()` restore an unfinished game on load. Three other `localStorage` keys: `pepper_identity_v1` (this device's player name — the "who am I" identity), `pepper_coplay_v1` (cached co-play stats for that identity) and `pepper_stats_data_v1` (the dashboard's cached game archive).
- Talks to the GAS backend through the `google.script.run` bridge (available only when served by GAS): `getPlayersFromSheet`, `addNewPlayerToSheet`, `saveGameData`, `getCoPlayStats`. All bridge calls are guarded by `gasAvailable()` so the UI degrades gracefully (alphabetical list, no identity sync) in local preview or before the backend is deployed.
- **Identity & player sorting**: on load the client resolves a device identity; the player-selection modal is searchable and sorted by `getCoPlayStats` (games shared with the current user, recency as tiebreaker, never-played-with at the bottom). The identity is auto-added to Team Red for a fresh game (editable; skipped on resume).
- Rows are added dynamically; `updateAllScores()` recalculates the running score after every result and decides whether to auto-append the next round or surface the upload button.
- The "Stats & Leaderboards" link resolves its URL through `getWebAppUrl()` (the sandboxed iframe can't read it from `window.location`) and appends `?page=stats&me=<identity>`.

**Stats dashboard (`static/stats.js`)** — A second page, not a second app. The backend hands over the raw parsed game archive (`getStatsData`) and **all aggregation happens client-side**, so a new stat is a `stats.html` change with no `Code.gs` redeploy. The archive is cached in `localStorage` under `pepper_stats_data_v1` and revalidated by game count (`getStatsData(knownCount)` returns `{unchanged:true}` when nothing has been logged since).
- `buildStats(games)` walks every game once and produces per-player cards, global aggregates, leaderboards and badges. Per-round point swings are derived from `runningScore` deltas — `pointsDelta` exists on only ~33 of 2,100 archived rounds and can't be relied on.
- The risk weights in `RISK` mirror `updateMasterStats()` in the backend so Risk Tolerance matches the `MasterStats` sheet. **Keep the two in sync.**
- Tunables at the top of the file: `ROOKIE_GAMES` (leaderboard rookie tag), `PEOPLE_MIN` (shared games before a best-partner/nemesis verdict), `BADGE_MIN` (games before a player can hold a title), `RATE_BADGE_MIN` (the higher floor for per-game titles, which a short record would otherwise swing), `RECENT_GAMES` (the "recent performance" window and the form dots).
- `renderGlobal()` builds each panel into a `panel.<name>` and assembles them from the `ORDER` array at the end — reordering the page means moving a name in that list, not moving code.
- `meter()` colour-codes every rate by the same band (`levelClass`: 0–40 poor / 40–60 low / 60–80 mid / 80+ high, the four `--lvl-*` pairs in [stats.css](static/stats.css)) — including rates that are bad news for the reader, like the enemy's make rate in Defence. A given percentage is always the same colour, whoever it belongs to; don't reintroduce an inverted scale. `bar()` is for magnitudes and stays accent-blue — a 2% share is not a failing grade. The band colours are a validated 4-slot palette and are only safe because they are redundant: keep the fill length and the printed percentage next to every meter.
- **Badges have one look.** `badgeCards()` draws both the global hall of fame and a player's "Titles held", off the `.badge-card` / `.badge-*` rules. Restyle in those two places only — never fork a variant for one of the pages.
- Hall-of-fame badges carry a `group`: `raw` (career totals), `rate` (the same feat per game) and `other` (rates of something other than games, plus one-off records). A new counting badge should get a `rate` counterpart, or whoever plays most wins it by default.
- Identity: `?me=` first (the scorekeeper passes it, since the two pages may not share a storage origin), then `pepper_identity_v1`, then whoever has played most. Co-play ordering for the player picker is computed from the archive, not read from `pepper_coplay_v1`, so it works on a first visit.

**Server (`google-apps-script.js`)** — `doGet` serves the scorekeeper, the stats page (`?page=stats`), and a JSON `?action=getPlayers`/`addPlayer` API used by a companion "Pepper Online" game; `doPost` accepts a finished-game payload. `saveGameData()` is the engine: it fans a game's JSON into three sheets — `GameHistory` (raw archive), `MasterStats` (per-player cumulative stats), `Relationships` (per-pair partner/opponent records). New sheets and players are auto-created on first use.
- `readGameHistoryRows_()` is the only correct way to read `GameHistory`: the live sheet has **no header row** (the header is written only for a freshly created sheet), so a blind `.slice(1)` drops the oldest game — which `getCoPlayStats` used to do.

## Domain rules baked into the code (don't break these)

These rules live in both client scoring and server stats and must stay consistent:

- **Teams**: exactly two teams, equal size, 2–3 players each (4- or 6-player games). `teamLeft` is always Red, `teamRight` is always Black.
- **Bids**: `3`–`8` (`2` is also allowed in 6-player games), plus `Small Pepper` (=12 pts, treated as 8 tricks) and `Big Pepper` (=24 pts). `No Trump` is only selectable on bids ≥6; `Ladies` only on bids ≥7 (see `updateRowVisuals`).
- **Scoring** (`updateAllScores`): a made numeric bid gives the bidding team `tricks` and the opponent `8 - tricks`. A scuppled bid penalizes the bidder by the bid value and gives the opponent `8 - tricks`. Pepper bids score/penalize the flat 12/24.
- **Agency / winning**: a game ends only when a team reaches ≥50 points **and had agency** on the deciding round — i.e. that team either made its own bid or scuppled the enemy's bid. The upload button appears only then.
- **Dealer rotation** (`recalcDealers`): the first 2 rounds (4-player) or 4 rounds (6-player) are manually selected and must alternate teams; subsequent dealers are auto-filled from the established rotation order.
