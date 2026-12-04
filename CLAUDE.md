# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A scorekeeper and analytics web app for the card game **Pepper**. The production app
does **not** run from this repo — it runs on **Google Apps Script (GAS)** with a Google
Sheet as its database. This repository is the development source / version-controlled
copy. There is no test or lint tooling, and the only build is `python deploy/build.py`,
which stitches each page into the single file GAS needs; deployment itself is manual
copy-paste into the GAS editor.

## Critical deployment constraint

On the GAS side, each **page** of the app must live in a single HTML file containing its
own HTML, CSS, and JavaScript. There are two pages, and `doGet` picks between them:

| GAS file | Served when | Built in this repo from |
|---|---|---|
| `index.html` | default (`HtmlService.createTemplateFromFile('index')`) | [templates/host-index.html](templates/host-index.html) + [static/script.js](static/script.js) + [static/styles.css](static/styles.css) |
| `stats.html` | `?page=stats` | [templates/host-stats.html](templates/host-stats.html) + [static/stats.js](static/stats.js) + [static/stats.css](static/stats.css) |

When editing, keep that recombination in mind: the host templates reference `../static/...`
only so they render during local Flask preview — those `<link>`/`<script>` tags become
inlined `<style>`/`<script>` blocks in the deployed GAS files.

**`python deploy/build.py` does the recombining** and writes [deploy/index.html](deploy/index.html)
and [deploy/stats.html](deploy/stats.html), which are what gets pasted into the GAS editor
(`Code.gs` is [google-apps-script.js](google-apps-script.js), pasted verbatim — the build does
not touch it). Those two files are **committed build output**: after changing anything under
`templates/` or `static/`, re-run the build and commit its result with the same change, or
`deploy/` quietly goes stale. Nothing enforces that. [deploy/README.md](deploy/README.md) has
the paste-and-deploy steps, including the new-version step that makes `/exec` actually serve
the change. The build asserts the two rules below rather than trusting a hand recombine.

Four things the recombine must preserve:
- **The page script is inlined in `<head>`, where jQuery does not exist yet** — jQuery and
  Bootstrap load at the end of `<body>`. So nothing in `script.js` or `stats.js` may touch
  `$` at the top level: both wait for `DOMContentLoaded`, which fires after those bottom
  scripts have run. A top-level `$()` throws as the page is parsed and takes every statement
  below it down with it, while the page still *looks* right, because function declarations
  are hoisted before any of it runs. That shipped once: the dashboard spun forever and the
  scorekeeper quietly lost everything its ready handler wires up. `deploy/build.py` now
  refuses to build a page whose script touches jQuery at brace depth 0, and `app.py` no
  longer reorders the script for preview — a preview that cannot reproduce this is worse
  than none. The error lands in the GAS iframe's console (`userCodeAppPanel`), not the top
  frame, which is why it can look like a page with no errors at all.
- **`stats.css` is deliberately loaded *after* Bootstrap** in `host-stats.html`; its rules are
  meant to win the cascade. Inline it in that same position.
- The host templates carry **no viewport meta tag** — `doGet` adds it with `addMetaTag`.
  (`app.py` injects one for preview only, so the phone layout can be checked locally.)
- Each host template carries the **site icon as two inlined PNG data URIs** (32 and 64px,
  cropped and re-rendered from [assets/favicon.ico](assets/favicon.ico), which is a single
  2048px frame and 1.7 MB). There is no `/favicon.ico` to fetch beside a single deployed
  file, so the icon has to travel inside it. Note what this does and does not reach: a GAS
  page renders inside Google's own outer page, whose tab icon comes from
  `HtmlService ... setFaviconUrl(url)` and needs a publicly hosted URL, not a data URI. So
  these links serve the local preview and any direct framing, while the icon users actually
  see is the wrapper's — [templates/index.html](templates/index.html) carries the same two
  plus a 180px `apple-touch-icon`, since that page is the one saved to a phone's home screen.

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

**Theming** — both pages have a sun/moon switch in the top right and share the
same mechanism, written out once per page because the two deploy as separate
files. A small block at the top of each JS file sets `data-theme` and
`data-bs-theme` on `<html>` *as the file is parsed*, from `localStorage`
(`pepper_theme_v1`) or `prefers-color-scheme` — it runs in `<head>`, which is what
stops the page flashing white before the dark theme lands. `data-bs-theme` is what
brings Bootstrap's own components along; the only one that needs help is
`.btn-outline-dark`, which keeps dark ink in both themes and so gets its variables
pointed at the light neutral.
- Each stylesheet declares its colours as roles in `:root` and the dark theme is a
  **second block of those same roles**, picked again against the dark surface —
  not a filter or an automatic flip. A literal hex inside a rule will not theme, so
  write new rules against a role. The two data-URI row backgrounds in
  [styles.css](static/styles.css) are the exception: their tick and cross are
  URL-encoded inside the URI where a token cannot reach, so dark has its own pair.
- The dashboard's four quality bands were re-picked rather than lightened, and
  validate better than the light set (worst normal 19.3, worst adjacent CVD 6.9).
  That CVD figure is only acceptable because the colour stays redundant — bar
  length plus a printed percentage — so keep that true of anything new.
- The dashboard's page background is a tiled SVG ticker tape — five trend lines over a faint grid, with the pepper from [assets/Pepper Icon.jpg](assets/Pepper%20Icon.jpg) dotted about and marked + or −. It is drawn only in shades of `--page`, so it is texture rather than another colour, and it lives as a readable data URI in [stats.css](static/stats.css) (one per theme, since a `var()` cannot reach inside a URI). The icon is traced line art, not a silhouette: the jpg was thresholded, the strokes boldened a little, and every ink region traced with its holes under `fill-rule="evenodd"`. The strokes were boldened during that trace, which is what lets the icon stay legible at the 20-30px it is drawn at; a re-trace has to keep the same weight or it will disappear at that size. Every tape starts and ends at the same height and the grid pitch divides the tile height exactly, which is what lets both cross the seam without a kink. Most of the tile hides behind the panels by design; the gutters are where it reads.
- **The scorekeeper's background is a ruled sheet plus a pepper field, and the two work differently on purpose.** The sheet is two `repeating-linear-gradient`s on `body` — cells in a spreadsheet's proportions at roughly twice the size — which costs nothing and follows `--grid-line` into the dark theme. The peppers are real elements in `#bg-peppers`, built by `layoutBackgroundPeppers()` in [script.js](static/script.js), **because their density has to grow as the sheet gets longer and a tiled background can only repeat**: the page is cut into bands and each band down asks for more peppers, so a fresh game shows a few and a twenty-round game is covered. Two things ease off band by band for the same reason: the pull toward the gutters, since deep bands ask for more peppers than two gutters can hold, and the pepper size, since at a fixed 115–210px the gap rule below caps a band at seven or eight and flattens the ramp exactly where it should be climbing. A hard bias or a fixed size makes the extra peppers fail to place rather than fill the sheet. Positions come from a hash of the pepper's own index, not a running sequence, so bands already on screen keep their peppers when a new round lengthens the page. Each pepper is two paths traced from `assets/*Pepper Icon.jpg` — a solid silhouette painted in `--page` so the sheet does not show through its middle, and the line art over it. Leaving the middle transparent makes them far too loud. **No two peppers touch**: each candidate is tried up to `BG_TRIES` times against the rotated boxes already placed, needs `BG_GAP` of clear space, and is dropped if none of its tries fit — which is also what caps the real density on a narrow screen, where the band counts cannot physically fit. Bands are placed in page order, so that dropping never disturbs a pepper further up.
- **`styles.css` is linked *before* Bootstrap, so Bootstrap wins `body`'s own `background-color` and `color`.** The page was really painting Bootstrap's white, which only showed once the peppers arrived and filled themselves with `--page`. `html[data-theme]` hands `--bs-body-bg` and `--bs-body-color` the roles instead — it outranks both Bootstrap's `:root` and its `[data-bs-theme="dark"]` block. Anything Bootstrap paints from `--bs-body-bg` that should look raised (`.modal-content`, the upload bar) then has to ask for `--surface`, and needs the specificity to beat Bootstrap from this file.
- **The wordmarks are inlined PNGs, black on transparent.** Each page's header carries one ([assets/Pepper Stats Logo.jpg](assets/Pepper%20Stats%20Logo.jpg) and [assets/Pepper Scoring Logo.jpg](assets/Pepper%20Scoring%20Logo.jpg)), as a base64 `background-image` on `.stats-title` / `.app-logo` with the real text left in the markup under `.visually-hidden`. They are engravings — far too much line work to trace the way the badges and the background pepper are — so they stay raster, scaled to 340px wide (2× their largest on-screen size) to hold the page weight down. Their white is turned into real transparency rather than left as a white box, which is what makes dark mode a single `filter: invert(1)`: black ink inverts to white and the alpha is untouched. A replacement has to be black-on-transparent too, or that one rule stops working.
- The two pages may not share a storage origin, so the scorekeeper hands the theme
  to the dashboard in the query string (`&theme=`) next to `me=`, and whatever
  arrives that way wins and is stored.

**Stats dashboard (`static/stats.js`)** — A second page, not a second app. The backend hands over the raw parsed game archive (`getStatsData`) and **all aggregation happens client-side**, so a new stat is a `stats.html` change with no `Code.gs` redeploy. The archive is cached in `localStorage` under `pepper_stats_data_v1` and revalidated by game count (`getStatsData(knownCount)` returns `{unchanged:true}` when nothing has been logged since).
- **The first visit on a device waits 20–35 seconds** on a cold Apps Script plus the whole archive crossing the bridge, so `startLoadingProgress()` runs on that path only (with a cached archive the block is hidden before it paints). The bar is a function of elapsed time, not real progress — the bridge reports none — so it eases toward 95% and never arrives on its own; the staged lines under it carry the point, which is that the wait happens once per device. Measured on the live deployment: ~30s cold, ~4s warm.
- `buildStats(games)` walks every game once and produces per-player cards, global aggregates, leaderboards and badges. Per-round point swings are derived from `runningScore` deltas — `pointsDelta` exists on only ~33 of 2,100 archived rounds and can't be relied on.
- The risk weights in `RISK` mirror `updateMasterStats()` in the backend so Risk Tolerance matches the `MasterStats` sheet. **Keep the two in sync.**
- Tunables at the top of the file: `ROOKIE_GAMES` (leaderboard rookie tag), `PEOPLE_MIN` (shared games before a best-partner/nemesis verdict), `BADGE_MIN` (games before a player can hold a title), `RATE_BADGE_MIN` (the higher floor for per-game titles, which a short record would otherwise swing), `RECENT_GAMES` (the "recent performance" window and the form dots).
- `renderGlobal()` builds each panel into a `panel.<name>` and assembles them from the `ORDER` array at the end — reordering the page means moving a name in that list, not moving code.
- `meter()` colour-codes every rate by the same band (`levelClass`: 0–40 poor / 40–60 low / 60–80 mid / 80+ high, the four `--lvl-*` pairs in [stats.css](static/stats.css)) — including rates that are bad news for the reader, like the enemy's make rate in Defence. A given percentage is always the same colour, whoever it belongs to; don't reintroduce an inverted scale. `bar()` is for magnitudes and stays accent-blue — a 2% share is not a failing grade. The band colours are a validated 4-slot palette and are only safe because they are redundant: keep the fill length and the printed percentage next to every meter.
- **Badges have one look.** `badgeCards()` draws both the global hall of fame and a player's "Titles held", off `badgeMedal()`, `badgeSkin()` and the `.badge-card` / `.badge-*` rules. Restyle in those places only — never fork a variant for one of the pages. The single permitted difference is `hideHolder`, and it is content rather than style.
- **Badge art is inline SVG, and has to stay that way.** Every badge is the award rosette in [assets/Pepper Ribbon.jpg](assets/Pepper Ribbon.jpg), redrawn by `badgeMedal()`: two notched tails, a pleated scalloped ring in the badge's hue, a taupe pleated layer half a pleat out of phase behind it, the pepper, and the badge's glyph laid over the pepper's body. The deployed page is one self-contained HTML file, so there is no asset folder to point at and the jpg is 375 KB before any recolouring. Redrawing it is also the only way one ribbon becomes fifteen. Never "upgrade" these to `<img>`.
- **The card wears the badge's colour, and is cut to a pentagon.** `badgeSkin()` hands the CSS three custom properties mixed from `hue` — the name plate's colour, a near-white face and a mid-tone edge. The card is a shield: flat top, pointed foot. Two things bite here. A `clip-path` takes the border off with the corners, so the outline is two stacked pseudo-elements wearing the same shape rather than a `border`; and the shape needs its padding back where it cuts, or the point goes through the card's own last line of text. Hexagon and octagon were tried and their polygons are kept in the comment above the rule.
- **The ribbon's geometry is all in `ROS`** — centre, pleat count, the two ring radii and lobe sizes, the face, and the tails' lean, width and notch. The 64×82 box it draws into is mirrored by `.badge-medal` in [stats.css](static/stats.css); change the two together or the rosette crops.
- **The pepper is on every badge, and only its colour changes.** `PEPPER_BODY` and `PEPPER_STALK` are traced from the same jpg — not redrawn — and `PEPPER_FACET` is the one lighter plane the deck paints down a pepper's left. The body is mixed from `hue` and kept pale so the glyph on top of it reads; the stalk is the one part that does not follow `hue`, because a green stem is what keeps fifteen recoloured rosettes reading as peppers. `PEP` and `GLYPH` place the pepper and the glyph inside the 64×82 box.
- **Everything else is mixed from `hue` by `shade()`** — both pleat tones, both tail tones, the pepper body and its facet. A badge declares exactly one colour, and that is worth keeping: it is why a new badge is nearly free.
- **A new badge is one `BADGE_ART` entry**: a `hue`, and `g`, a glyph drawn in a 24×24 box. Two placeholders are substituted in — `"C"` is the hue and `"P"` the parchment, which is how a glyph knocks its own detail back out (the keyhole, the broom bristles). An entry may add `box` to override `GLYPH`, the way Pepper King's crown sits up on the shoulders. Keep a glyph **on** the pepper: drawn over the rosette it is the same hue as the pleats and disappears.
- **Do not try to trace the deck paintings.** It was tried: quantise to flat regions, trace each one. It fails on exactly the cases that matter, because a region trace loses whatever sits in front of something its own colour — the pepper vanished out of the burning aces, and several came back blotchy. A flat silhouette traces fine — the pepper on the badges is lifted straight out of the ribbon art by flood-filling inward from its middle, which works because the sticker's white keyline seals it. A painting does not.
- The badge palette (`--deck-*` in [stats.css](static/stats.css)) is the **card deck's**, sampled from the art in `../PepperDeckPlanning`, and the badges are the only thing on the page wearing it — everything else stays on the dashboard roles. A badge `hue` colours its rosette and its glyph, and is a deep relative of one of the deck's pepper varieties. It is decoration, never meaning: the glyph and the title carry that, so two ribbons a reader cannot separate cost nothing. Every hue clears 3:1 against the pale pepper it is drawn on; keep that true of a new one.
- Hall-of-fame badges carry a `group`, and `BADGE_GROUPS` sets both the titles and the order they appear in: `rate` (Performance), `other` (Distinctions) and `raw` (Career Totals). Performance leads deliberately — a per-game rate does not simply reward whoever has shown up most — so a new counting badge should get a `rate` counterpart, or the biggest attender wins it by default.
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
