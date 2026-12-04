// Pepper stats dashboard — client logic.
//
// DEPLOYMENT: this file and static/stats.css are inlined into a single `stats.html`
// in the Google Apps Script project (served by doGet when ?page=stats), exactly the
// way script.js/styles.css are inlined into `index.html`. See CLAUDE.md.
//
// The backend (getStatsData) hands over the raw parsed game archive and nothing else;
// every number on this page is aggregated here, so adding a stat is a stats.html
// change with no Code.gs redeploy. The archive is cached in localStorage and
// revalidated by game count on each visit.

const STATS_CACHE_KEY = 'pepper_stats_data_v1';
const IDENTITY_KEY = 'pepper_identity_v1'; // same key the scorekeeper writes

const ROOKIE_GAMES = 10; // under this, a player is tagged "rookie" on leaderboards
const PEOPLE_MIN = 3;    // shared games before a partner/nemesis verdict is offered
const BADGE_MIN = 10;    // games before a player can hold a badge
// Per-game rate badges divide by games played, so a short record swings them wildly
// (3 peppers in 10 games would outrank 38 in 90). They get a higher floor.
const RATE_BADGE_MIN = 20;
const RECENT_GAMES = 10; // the "recent performance" window, and the form dots

const BID_ORDER = ['2', '3', '4', '5', '6', '7', '8', 'Small Pepper', 'Big Pepper'];
const SUIT_ORDER = ['Spades', 'Hearts', 'Diamonds', 'Clubs', 'No Trump', 'Ladies'];
const SUIT_GLYPH = {
  'Spades': '♠', 'Hearts': '♥', 'Diamonds': '♦',
  'Clubs': '♣', 'No Trump': '', 'Ladies': '♕'
};

// Mirror of the risk weights in updateMasterStats() (Code.gs) so Risk Tolerance here
// matches the MasterStats sheet. Keep the two in sync.
const RISK = {
  '2': 5, '3': 10, '4': 10, '5': 25, '6': 50,
  '7': 75, '8': 85, 'Small Pepper': 90, 'Big Pepper': 100
};
const PEPPER_POINTS = { 'Small Pepper': 12, 'Big Pepper': 24 };

let games = [];          // chronological
let roster = [];         // names from the players sheet
let stats = null;        // output of buildStats()
let currentUser = null;  // whose card is on screen
let coPlayStats = {};    // { name: { games, lastPlayed } } for the device identity
let deviceUser = null;   // the identity this device remembers
// On by default: without it the Win % board is ten 1-0 rookies at 100% before the
// first real standing. The switch is the way back to everyone.
let regularsOnly = true;

// --- BOOT ---------------------------------------------------------------------

// --- THEME -------------------------------------------------------------------
// applyTheme() is called below as this file is parsed, in <head>, so the page
// paints in the right theme instead of flashing white first. data-bs-theme goes
// on alongside our own attribute, which brings Bootstrap's components with us.
//
// The two pages may not share a storage origin (the same reason the scorekeeper
// passes ?me=), so it passes ?theme= as well; whatever arrives that way wins and
// is written to this origin's storage. In GAS the real query string belongs to
// the parent frame, so that can only happen after the bridge answers — hence the
// stored/system guess first and the URL second.
const THEME_KEY = 'pepper_theme_v1';

function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  const el = document.documentElement;
  el.setAttribute('data-theme', t);
  el.setAttribute('data-bs-theme', t);
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.setAttribute('aria-checked', t === 'dark' ? 'true' : 'false');
  return t;
}

function setTheme(theme) {
  const t = applyTheme(theme);
  try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* private mode */ }
}

function prefersDark() {
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

(function () {
  let stored = null;
  try { stored = localStorage.getItem(THEME_KEY); } catch (e) { /* private mode */ }
  applyTheme(stored || (prefersDark() ? 'dark' : 'light'));
})();

function gasAvailable() {
  return typeof google !== 'undefined' && google.script && google.script.run;
}

let booted = false;

// DOMContentLoaded, NOT $(document).ready: this file is parsed in <head>, where
// jQuery does not exist yet — it loads at the end of <body>. A top-level $() here
// throws before the rest of the file is reached, which on this page means nothing
// ever boots and the spinner spins forever. DOMContentLoaded fires after those
// bottom scripts have run, so $ is there inside the callback.
document.addEventListener('DOMContentLoaded', function () {
  $('#theme-toggle').on('click', function () {
    setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });
  applyTheme(document.documentElement.getAttribute('data-theme')); // sync aria-checked

  // The real query string belongs to the parent frame when GAS serves this page, so
  // ?me=<name> has to be fetched through the bridge before the first render.
  if (typeof google !== 'undefined' && google.script && google.script.url) {
    google.script.url.getLocation(function (loc) {
      window.GAS_PARAMS = (loc && loc.parameter) ? loc.parameter : {};
      boot();
    });
    setTimeout(boot, 1500); // safety net: boot anyway if the callback never lands
  } else {
    boot();
  }
});

function boot() {
  const urlTheme = readUrlParam('theme');
  if (urlTheme) setTheme(urlTheme);
  if (booted) return;
  booted = true;

  deviceUser = localStorage.getItem(IDENTITY_KEY);
  currentUser = resolveStartingPlayer();
  wireBackLink();

  $('#tab-player').on('click', function () { showView('player'); });
  $('#tab-global').on('click', function () { showView('global'); });
  $('#btn-pick-player').on('click', openPlayerModal);
  $('#player-search').on('input', function () { renderPlayerPicker($(this).val()); });
  $('#player-list').on('click', '.player-option', function () {
    selectPlayer($(this).attr('data-name'));
  });
  // JS owns the default, so the markup and the filter can never disagree.
  $('#chk-regulars').prop('checked', regularsOnly).on('change', function () {
    regularsOnly = $(this).is(':checked');
    renderGlobal();
  });

  const cache = readStatsCache();
  if (cache) {
    // Painted from the device's copy straight away; the fetch below only
    // revalidates, so there is nothing to wait for and nothing to explain.
    applyData(cache.games, cache.roster);
    hideLoading();
  } else {
    startLoadingProgress();
  }
  loadStatsData(cache ? cache.gameCount : 0);
}

// Back to the scorekeeper. The sandboxed iframe cannot read the web app URL off
// window.location, so the backend hands it over.
function wireBackLink() {
  if (gasAvailable()) {
    google.script.run.withSuccessHandler(function (url) {
      if (url) $('#back-link').attr('href', url);
    }).getWebAppUrl();
  } else {
    $('#back-link').attr('href', '/dev'); // local Flask preview
  }
}

// The scorekeeper passes ?me=<name> when it opens this page, which survives the
// iframe-sandbox origin differing between the two pages. localStorage is the
// fallback for a direct visit or a bookmark.
function resolveStartingPlayer() {
  const fromUrl = readUrlParam('me');
  if (fromUrl) {
    localStorage.setItem(IDENTITY_KEY, fromUrl); // remember on this origin too
    if (!deviceUser) deviceUser = fromUrl;
    return fromUrl;
  }
  return deviceUser;
}

function readUrlParam(key) {
  try {
    const q = new URLSearchParams(window.location.search).get(key);
    if (q) return q;
  } catch (e) { /* fall through */ }
  // Inside GAS the real query string belongs to the parent frame; the page asks
  // google.script.url for it and stashes the answer here.
  if (window.GAS_PARAMS && window.GAS_PARAMS[key]) {
    const v = window.GAS_PARAMS[key];
    return Array.isArray(v) ? v[0] : v;
  }
  return null;
}

// --- THE COLD-START WAIT ------------------------------------------------------
// A first visit has to wake Apps Script up and pull the entire archive across the
// google.script.run bridge, which measured 20-35 seconds. That used to be a bare
// spinner on a dark page, and it reads exactly like a page that is broken.
//
// The bridge reports no progress, so the bar is a function of elapsed time and is
// honest about it by never arriving: it eases toward 95% and the dashboard simply
// replaces the whole block when the data lands. The staged lines carry the part
// that actually helps — that this is one slow fetch, and only on this device's
// first visit.
const LOAD_STAGES = [
  { at: 0, text: 'Crunching the archive...' },
  { at: 3, text: 'Fetching every game from the Google Sheet...',
    note: 'The first visit pulls the whole archive.' },
  { at: 10, text: 'Still fetching...',
    note: 'Google can take half a minute to wake the script up. Your device keeps a copy, so this only happens once.' },
  { at: 25, text: 'Nearly there...',
    note: 'Still waiting on Google. Your device keeps a copy, so this only happens once.' }
];
const LOAD_HALFLIFE = 11;   // seconds for the bar to cover half the ground left

let loadTimer = null;

function startLoadingProgress() {
  const bar = document.getElementById('loading-bar');
  const text = document.getElementById('loading-text');
  const note = document.getElementById('loading-note');
  if (!bar || !text || !note) return;

  bar.classList.remove('d-none');
  const t0 = Date.now();
  let shown = -1;

  const tick = function () {
    const t = (Date.now() - t0) / 1000;
    let i = 0;
    while (i + 1 < LOAD_STAGES.length && LOAD_STAGES[i + 1].at <= t) i++;
    if (i !== shown) {
      shown = i;
      text.textContent = LOAD_STAGES[i].text;
      note.textContent = LOAD_STAGES[i].note || '';
    }
    bar.firstElementChild.style.width =
      ((1 - Math.pow(2, -t / LOAD_HALFLIFE)) * 95).toFixed(1) + '%';
  };

  tick();
  loadTimer = setInterval(tick, 250);
}

function hideLoading() {
  if (loadTimer) { clearInterval(loadTimer); loadTimer = null; }
  $('#loading').addClass('d-none');
}

function loadStatsData(knownCount) {
  const onData = function (res) {
    if (!res) return;
    if (res.unchanged) { hideLoading(); return; }
    writeStatsCache(res);
    applyData(res.games || [], res.roster || []);
    hideLoading();
  };
  const onFail = function (err) {
    hideLoading();
    if (!games.length) {
      $('#fatal').removeClass('d-none');
      $('#fatal-text').text('Could not load the game archive. '
        + ((err && err.message) ? err.message : ''));
    }
  };

  if (gasAvailable()) {
    google.script.run.withSuccessHandler(onData).withFailureHandler(onFail)
      .getStatsData(knownCount || 0);
    return;
  }
  // Local Flask preview: same payload shape, served from the db snapshot CSVs.
  fetch('/dev-data/stats.json')
    .then(function (r) { return r.json(); })
    .then(onData)
    .catch(onFail);
}

function applyData(gameList, rosterList) {
  games = (gameList || []).slice().sort(function (a, b) {
    return String(a.date || '').localeCompare(String(b.date || ''));
  });
  roster = rosterList || [];
  stats = buildStats(games);
  coPlayStats = coPlayFromArchive(deviceUser);

  if (!currentUser || !stats.players[currentUser]) {
    currentUser = pickFallbackPlayer();
  }
  renderPlayer();
  renderGlobal();
  $('#content').removeClass('d-none');
}

// With no remembered identity, lead with whoever has played the most games.
function pickFallbackPlayer() {
  let best = null;
  Object.keys(stats.players).forEach(function (n) {
    if (!best || stats.players[n].games > stats.players[best].games) best = n;
  });
  return best;
}

function readStatsCache() {
  try {
    const raw = localStorage.getItem(STATS_CACHE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return (obj && obj.games && obj.games.length) ? obj : null;
  } catch (e) { return null; }
}

function writeStatsCache(res) {
  try {
    localStorage.setItem(STATS_CACHE_KEY, JSON.stringify({
      gameCount: res.gameCount, games: res.games, roster: res.roster
    }));
  } catch (e) { /* quota or private mode: the page just refetches next visit */ }
}

// Co-play (who this device plays with, and how recently) is derived straight from
// the archive rather than read out of the scorekeeper cache: same ordering rule,
// but it also works on a first visit or a fresh storage origin.
function coPlayFromArchive(me) {
  const c = me ? stats.players[me] : null;
  if (!c) return {};
  const out = {};
  const add = function (map) {
    Object.keys(map).forEach(function (n) {
      if (!out[n]) out[n] = { games: 0, lastPlayed: '' };
      out[n].games += map[n].g;
      if (map[n].last > out[n].lastPlayed) out[n].lastPlayed = map[n].last;
    });
  };
  add(c.partners);
  add(c.opponents);
  return out;
}

// --- AGGREGATION --------------------------------------------------------------

function blankCard(name) {
  return {
    name: name, games: 0, wins: 0, losses: 0, pointDiff: 0, first: '', last: '',
    bids: 0, made: 0, set: 0, riskTotal: 0, bidValueSum: 0, numericBids: 0,
    byBid: {}, bySuit: {}, perfect: 0,
    smallPepper: { a: 0, m: 0 }, bigPepper: { a: 0, m: 0 }, ladies: { a: 0, m: 0 },
    overtricks: 0, madeNumeric: 0, trickSum: 0, pointsAsBidder: 0, pointsLostOnSets: 0,
    clutch: { a: 0, m: 0 }, closers: 0, closeGames: { g: 0, w: 0 },
    def: { rounds: 0, sets: 0, stolen: 0, bySuit: {} },
    partners: {}, opponents: {}, byMonth: {}, log: [], comboCount: {},
    biggestWin: null, worstLoss: null, biggestComeback: null, longestGame: null,
    bestBidGame: null
  };
}

function tally(bucket, key, made) {
  if (!bucket[key]) bucket[key] = { a: 0, m: 0 };
  bucket[key].a++;
  if (made) bucket[key].m++;
}

function bidTricks(bid) {
  if (PEPPER_POINTS[bid]) return 8; // a pepper is a bid for all eight tricks
  const n = parseInt(bid, 10);
  return isNaN(n) ? 0 : n;
}

// Per-round point swing for each team, derived from runningScore (pointsDelta is
// only present on a handful of archived rounds, so it cannot be relied on).
function roundDeltas(game) {
  let pr = 0, pb = 0;
  return (game.history || []).map(function (r) {
    const rs = r.runningScore || { red: pr, black: pb };
    const d = { red: (rs.red || 0) - pr, black: (rs.black || 0) - pb };
    pr = rs.red || 0; pb = rs.black || 0;
    return d;
  });
}

function buildStats(gameList) {
  const players = {};
  const cardFor = function (n) {
    if (!players[n]) players[n] = blankCard(n);
    return players[n];
  };

  const global = {
    games: 0, rounds: 0, points: 0, redWins: 0, blackWins: 0, sixPlayer: 0,
    byBid: {}, bySuit: {}, byMonth: {}, marginSum: 0, roundSum: 0,
    // bid value -> { sum, n } of the bidding team's NET point swing on that round
    // (their points minus the defenders'), which is what actually walks a team
    // toward 50. A made 4 scores 4 and hands the defence 4, so it nets nothing.
    valueByBid: {},
    firstBidderWins: 0, firstBidderGames: 0, first: '', last: '',
    records: {
      comeback: null, blowout: null, longest: null, shortest: null,
      highScoring: null, peppers: null
    }
  };

  gameList.forEach(function (game, gi) {
    const red = (game.teams && game.teams.red) || [];
    const black = (game.teams && game.teams.black) || [];
    const all = red.concat(black);
    if (!all.length) return;

    const redWon = game.winner === 'Red';
    const fs = game.finalScore || { red: 0, black: 0 };
    const margin = Math.abs((fs.red || 0) - (fs.black || 0));
    const history = game.history || [];
    const rounds = history.length;
    const deltas = roundDeltas(game);
    const date = game.date || '';
    const month = date.slice(0, 7);

    // --- global, game level
    global.games++;
    global.rounds += rounds;
    global.points += (fs.red || 0) + (fs.black || 0);
    global.marginSum += margin;
    global.roundSum += rounds;
    if (redWon) global.redWins++; else global.blackWins++;
    if (red.length > 2) global.sixPlayer++;
    if (!global.first || date < global.first) global.first = date;
    if (date > global.last) global.last = date;
    global.byMonth[month] = (global.byMonth[month] || 0) + 1;

    if (rounds && history[0].bidder) {
      global.firstBidderGames++;
      const openerRed = red.indexOf(history[0].bidder) !== -1;
      if (openerRed === redWon) global.firstBidderWins++;
    }

    // Largest deficit this side faced at any point in the game.
    const deficitFor = function (side) {
      const other = side === 'red' ? 'black' : 'red';
      let worst = 0;
      history.forEach(function (r) {
        const rs = r.runningScore || {};
        worst = Math.max(worst, (rs[other] || 0) - (rs[side] || 0));
      });
      return worst;
    };

    // --- records
    const label = red.join(' & ') + ' vs ' + black.join(' & ');
    const rec = global.records;
    const deficit = deficitFor(redWon ? 'red' : 'black');
    if (!rec.comeback || deficit > rec.comeback.value) {
      rec.comeback = { value: deficit, date: date, label: label, winner: game.winner };
    }
    if (!rec.blowout || margin > rec.blowout.value) {
      rec.blowout = { value: margin, date: date, label: label, winner: game.winner };
    }
    if (!rec.longest || rounds > rec.longest.value) {
      rec.longest = { value: rounds, date: date, label: label };
    }
    if (!rec.shortest || rounds < rec.shortest.value) {
      rec.shortest = { value: rounds, date: date, label: label };
    }
    const combined = (fs.red || 0) + (fs.black || 0);
    if (!rec.highScoring || combined > rec.highScoring.value) {
      rec.highScoring = { value: combined, date: date, label: label };
    }
    const pepperCount = history.filter(function (r) {
      return PEPPER_POINTS[r.bid];
    }).length;
    if (!rec.peppers || pepperCount > rec.peppers.value) {
      rec.peppers = { value: pepperCount, date: date, label: label };
    }

    // --- per player, game level
    all.forEach(function (p) {
      const c = cardFor(p);
      const onRed = red.indexOf(p) !== -1;
      const mine = onRed ? (fs.red || 0) : (fs.black || 0);
      const theirs = onRed ? (fs.black || 0) : (fs.red || 0);
      const won = onRed === redWon;

      c.games++;
      if (won) c.wins++; else c.losses++;
      c.pointDiff += mine - theirs;
      if (!c.first || date < c.first) c.first = date;
      if (date > c.last) c.last = date;

      if (!c.byMonth[month]) c.byMonth[month] = { games: 0, wins: 0, diff: 0 };
      c.byMonth[month].games++;
      if (won) c.byMonth[month].wins++;
      c.byMonth[month].diff += mine - theirs;

      if (margin <= 10) { c.closeGames.g++; if (won) c.closeGames.w++; }

      const mates = (onRed ? red : black).filter(function (x) { return x !== p; });
      const foes = onRed ? black : red;
      mates.forEach(function (m) {
        if (!c.partners[m]) c.partners[m] = { g: 0, w: 0, last: '' };
        c.partners[m].g++;
        if (won) c.partners[m].w++;
        if (date > c.partners[m].last) c.partners[m].last = date;
      });
      foes.forEach(function (f) {
        if (!c.opponents[f]) c.opponents[f] = { g: 0, w: 0, last: '' };
        c.opponents[f].g++;
        if (won) c.opponents[f].w++;
        if (date > c.opponents[f].last) c.opponents[f].last = date;
      });

      c.log.push({
        date: date, won: won, margin: mine - theirs, rounds: rounds,
        mates: mates, foes: foes, order: gi
      });

      if (won) {
        const def = deficitFor(onRed ? 'red' : 'black');
        if (!c.biggestComeback || def > c.biggestComeback.value) {
          c.biggestComeback = { value: def, date: date, foes: foes.join(' & ') };
        }
        if (!c.biggestWin || (mine - theirs) > c.biggestWin.value) {
          c.biggestWin = {
            value: mine - theirs, date: date, foes: foes.join(' & '),
            score: mine + '–' + theirs
          };
        }
      } else if (!c.worstLoss || (theirs - mine) > c.worstLoss.value) {
        c.worstLoss = {
          value: theirs - mine, date: date, foes: foes.join(' & '),
          score: mine + '–' + theirs
        };
      }
      if (!c.longestGame || rounds > c.longestGame.value) {
        c.longestGame = { value: rounds, date: date };
      }
    });

    // --- per round
    const pointsThisGame = {}; // player -> points generated while holding the bid
    const bidsThisGame = {};   // player -> { a, m }, folded into the log below so
                               // "last 10 games" can report a bid success rate
    history.forEach(function (r, ri) {
      const bidder = r.bidder;
      const bid = String(r.bid);
      const suit = r.suit;
      const made = r.result === 'made';
      const d = deltas[ri] || { red: 0, black: 0 };
      const prev = ri > 0
        ? (history[ri - 1].runningScore || { red: 0, black: 0 })
        : { red: 0, black: 0 };

      tally(global.byBid, bid, made);
      tally(global.bySuit, suit, made);

      if (!bidder) return;
      const bidderRed = red.indexOf(bidder) !== -1;
      const defTeam = bidderRed ? black : red;

      if (!global.valueByBid[bid]) global.valueByBid[bid] = { sum: 0, n: 0 };
      global.valueByBid[bid].sum += bidderRed ? (d.red - d.black) : (d.black - d.red);
      global.valueByBid[bid].n++;
      const bidDelta = bidderRed ? d.red : d.black;
      const defDelta = bidderRed ? d.black : d.red;

      // the bidder
      const c = cardFor(bidder);
      c.bids++;
      if (made) c.made++; else c.set++;
      c.riskTotal += (suit === 'Ladies') ? 100 : (RISK[bid] || 0);
      tally(c.byBid, bid, made);
      tally(c.bySuit, suit, made);
      c.trickSum += (r.tricks || 0);
      c.pointsAsBidder += bidDelta;
      pointsThisGame[bidder] = (pointsThisGame[bidder] || 0) + bidDelta;
      if (!bidsThisGame[bidder]) bidsThisGame[bidder] = { a: 0, m: 0 };
      bidsThisGame[bidder].a++;
      if (made) bidsThisGame[bidder].m++;
      if (!made) c.pointsLostOnSets += Math.abs(bidDelta);
      if (made && r.tricks === 8) c.perfect++;
      if (bid === 'Small Pepper') { c.smallPepper.a++; if (made) c.smallPepper.m++; }
      if (bid === 'Big Pepper') { c.bigPepper.a++; if (made) c.bigPepper.m++; }
      if (suit === 'Ladies') { c.ladies.a++; if (made) c.ladies.m++; }

      if (!PEPPER_POINTS[bid]) {
        const nBid = bidTricks(bid);
        c.bidValueSum += nBid;
        c.numericBids++;
        if (made) {
          c.madeNumeric++;
          c.overtricks += Math.max(0, (r.tricks || 0) - nBid);
        }
      }
      const combo = bid + ' ' + suit;
      c.comboCount[combo] = (c.comboCount[combo] || 0) + 1;

      // clutch: somebody was already in sight of 50 when this bid was taken
      if (Math.max(prev.red || 0, prev.black || 0) >= 40) {
        c.clutch.a++;
        if (made) c.clutch.m++;
      }

      // the defenders
      defTeam.forEach(function (p) {
        const dc = cardFor(p);
        dc.def.rounds++;
        tally(dc.def.bySuit, suit, made);
        if (!made) { dc.def.sets++; dc.def.stolen += defDelta; }
      });

      // Closing it out: on the deciding round the winners either made their own bid
      // or scuppled the enemy (the agency rule the scorekeeper enforces).
      if (ri === rounds - 1) {
        const winners = redWon ? red : black;
        if (made && winners.indexOf(bidder) !== -1) {
          cardFor(bidder).closers++;
        } else if (!made && winners.indexOf(bidder) === -1) {
          winners.forEach(function (p) { cardFor(p).closers++; });
        }
      }
    });

    Object.keys(pointsThisGame).forEach(function (p) {
      const c = players[p];
      if (!c.bestBidGame || pointsThisGame[p] > c.bestBidGame.value) {
        c.bestBidGame = { value: pointsThisGame[p], date: date };
      }
    });

    // This game's log entry was pushed before the rounds were walked, so the bid
    // counts are attached now that they are known.
    all.forEach(function (p) {
      const entry = players[p].log[players[p].log.length - 1];
      if (!entry) return;
      const b = bidsThisGame[p] || { a: 0, m: 0 };
      entry.bids = b.a;
      entry.made = b.m;
    });
  });

  Object.keys(players).forEach(function (n) { derive(players[n]); });

  global.avgMargin = global.games ? global.marginSum / global.games : 0;
  global.avgRounds = global.games ? global.roundSum / global.games : 0;
  global.playerCount = Object.keys(players).length;

  const out = { players: players, global: global };
  out.leaderboards = buildLeaderboards(players);
  out.badges = buildBadges(players);
  return out;
}

function derive(c) {
  c.winPct = c.games ? c.wins / c.games : 0;
  c.successPct = c.bids ? c.made / c.bids : 0;
  c.risk = c.bids ? Math.round(c.riskTotal / c.bids) : 0;
  c.avgBid = c.numericBids ? c.bidValueSum / c.numericBids : 0;
  c.avgTricks = c.bids ? c.trickSum / c.bids : 0;
  c.overtrickRate = c.madeNumeric ? c.overtricks / c.madeNumeric : 0;
  c.pointsPerBid = c.bids ? c.pointsAsBidder / c.bids : 0;
  c.setRate = c.def.rounds ? c.def.sets / c.def.rounds : 0;
  c.clutchPct = c.clutch.a ? c.clutch.m / c.clutch.a : 0;
  c.peppers = {
    a: c.smallPepper.a + c.bigPepper.a,
    m: c.smallPepper.m + c.bigPepper.m
  };
  c.pepperPct = c.peppers.a ? c.peppers.m / c.peppers.a : 0;
  c.rookie = c.games < ROOKIE_GAMES;

  // favourite suit — the most-bid suit, same rule as the MasterStats sheet
  let fav = '', favN = -1;
  SUIT_ORDER.forEach(function (s) {
    const n = c.bySuit[s] ? c.bySuit[s].a : 0;
    if (n > favN) { favN = n; fav = s; }
  });
  c.favSuit = c.bids ? fav : '';

  let combo = '', comboN = 0;
  Object.keys(c.comboCount).forEach(function (k) {
    if (c.comboCount[k] > comboN) { comboN = c.comboCount[k]; combo = k; }
  });
  c.signature = combo ? { combo: combo, count: comboN } : null;

  // streaks, form and the running differential, in played order
  c.log.sort(function (a, b) {
    return String(a.date).localeCompare(String(b.date)) || (a.order - b.order);
  });
  let bestW = 0, bestL = 0, runW = 0, runL = 0, running = 0;
  c.diffSeries = [];
  c.log.forEach(function (g) {
    if (g.won) { runW++; runL = 0; } else { runL++; runW = 0; }
    bestW = Math.max(bestW, runW);
    bestL = Math.max(bestL, runL);
    running += g.margin;
    c.diffSeries.push(running);
  });
  if (c.log.length) {
    const last = c.log[c.log.length - 1];
    c.streak = { type: last.won ? 'W' : 'L', length: last.won ? runW : runL };
  } else {
    c.streak = { type: '', length: 0 };
  }
  c.longestWin = bestW;
  c.longestLoss = bestL;
  // Kept in played order here; formDots() is what reverses it for display.
  c.form = c.log.slice(-RECENT_GAMES).map(function (g) {
    return { won: g.won, date: g.date };
  });

  // The same window as the form dots, summarised: how this player is going now
  // rather than across their whole career.
  const recent = c.log.slice(-RECENT_GAMES);
  let rWins = 0, rDiff = 0, rBids = 0, rMade = 0;
  recent.forEach(function (g) {
    if (g.won) rWins++;
    rDiff += g.margin;
    rBids += g.bids || 0;
    rMade += g.made || 0;
  });
  c.recent = {
    games: recent.length,
    wins: rWins,
    losses: recent.length - rWins,
    winPct: recent.length ? rWins / recent.length : 0,
    pointDiff: rDiff,
    bids: rBids,
    made: rMade,
    successPct: rBids ? rMade / rBids : 0
  };

  c.people = {
    bestPartner: pickPerson(c.partners, 'best'),
    worstPartner: pickPerson(c.partners, 'worst'),
    nemesis: pickPerson(c.opponents, 'worst'),
    victim: pickPerson(c.opponents, 'best'),
    mostWith: pickPerson(c.partners, 'most'),
    partnerList: rankPeople(c.partners),
    opponentList: rankPeople(c.opponents)
  };
}

// Best/worst by win rate among people met at least PEOPLE_MIN times; when nobody
// clears that bar, fall back to the most-played pairing and flag it as thin.
function pickPerson(map, kind) {
  const names = Object.keys(map);
  if (!names.length) return null;
  const wrap = function (n, thin) {
    return {
      name: n, g: map[n].g, w: map[n].w, l: map[n].g - map[n].w,
      rate: map[n].w / map[n].g, thin: !!thin
    };
  };
  if (kind === 'most') {
    return wrap(names.reduce(function (a, b) { return map[b].g > map[a].g ? b : a; }), false);
  }
  const eligible = names.filter(function (n) { return map[n].g >= PEOPLE_MIN; });
  const pool = eligible.length ? eligible : names;
  const better = function (a, b) {
    const ra = map[a].w / map[a].g, rb = map[b].w / map[b].g;
    if (ra !== rb) return kind === 'best' ? (rb > ra ? b : a) : (rb < ra ? b : a);
    return map[b].g > map[a].g ? b : a; // more shared games breaks the tie
  };
  return wrap(pool.reduce(better), !eligible.length);
}

function rankPeople(map) {
  return Object.keys(map).map(function (n) {
    return {
      name: n, g: map[n].g, w: map[n].w,
      l: map[n].g - map[n].w, rate: map[n].w / map[n].g
    };
  }).sort(function (a, b) { return b.g - a.g || a.name.localeCompare(b.name); });
}

// --- LEADERBOARDS & BADGES ----------------------------------------------------

const BOARDS = [
  { key: 'winPct', label: 'Win %', fmt: pct, note: 'record', sub: function (c) { return c.wins + '–' + c.losses; } },
  { key: 'pointDiff', label: 'Point +/-', fmt: signed, note: 'games', sub: function (c) { return c.games + ' games'; } },
  { key: 'successPct', label: 'Bid success', fmt: pct, note: 'bids', sub: function (c) { return c.bids + ' bids'; }, need: function (c) { return c.bids > 0; } },
  { key: 'risk', label: 'Risk tolerance', fmt: function (v) { return Math.round(v); }, note: 'bids', sub: function (c) { return c.bids + ' bids'; }, need: function (c) { return c.bids > 0; } },
  { key: 'setRate', label: 'Defensive set rate', fmt: pct, note: 'defended', sub: function (c) { return c.def.sets + ' of ' + c.def.rounds; }, need: function (c) { return c.def.rounds >= 20; } },
  { key: 'overtrickRate', label: 'Overtricks per made bid', fmt: function (v) { return v.toFixed(2); }, note: 'made bids', sub: function (c) { return c.madeNumeric + ' made bids'; }, need: function (c) { return c.madeNumeric >= 10; } },
  { key: 'pepperMade', label: 'Peppers made', fmt: function (v) { return v; }, note: 'attempts', sub: function (c) { return c.peppers.a + ' attempted'; }, need: function (c) { return c.peppers.a > 0; } },
  { key: 'perfect', label: 'Perfect hands', fmt: function (v) { return v; }, note: 'bids', sub: function (c) { return c.bids + ' bids'; }, need: function (c) { return c.perfect > 0; } }
];

function boardValue(c, key) {
  if (key === 'pepperMade') return c.peppers.m;
  return c[key];
}

function buildLeaderboards(players) {
  const out = {};
  BOARDS.forEach(function (b) {
    out[b.key] = Object.keys(players)
      .map(function (n) { return players[n]; })
      .filter(function (c) { return b.need ? b.need(c) : true; })
      .map(function (c) {
        return {
          name: c.name, value: boardValue(c, b.key), games: c.games,
          rookie: c.rookie, sub: b.sub(c)
        };
      })
      .sort(function (a, b2) { return b2.value - a.value || b2.games - a.games; });
  });
  return out;
}

// Badges need BADGE_MIN games — a 1-0 newcomer is not the Table Boss.
//
// `group` splits the hall of fame three ways, because a raw total and a per-game
// rate reward opposite things: whoever shows up most will win every counting
// badge, so each one gets a `rate` counterpart that divides by games played.
// `other` holds the badges that are already a rate of something that is not games
// (bid success, set rate) or a single-game record, so they have no counterpart.
const RATE_FMT = function (v) { return v.toFixed(2); };
const GAMES_DETAIL = function (c) { return 'in ' + plural(c.games, 'game'); };
const OF_GAMES = function (get) {
  return function (c) { return get(c) + ' in ' + plural(c.games, 'game'); };
};

// --- BADGE ART ----------------------------------------------------------------
// Every badge is the award rosette from `assets/Pepper Ribbon.jpg`, redrawn in
// SVG: a pleated scalloped ring, a second pleated layer inside it, two notched
// tails behind, and a parchment face carrying that badge's glyph. The deployed
// page is a SINGLE html file in the GAS project, so there is no folder of assets
// to point at and base64-inlining the art would add megabytes to it. Redrawing
// the shape also buys the thing the image could not do: the same ribbon in a
// different colour for every badge, for nothing.
//

// The bell pepper from the ribbon art, in its own 24x24 box. Traced, not
// redrawn: the pepper is sealed inside the sticker's white keyline, so a flood
// fill out from the middle of it lifts the silhouette cleanly — the thing a
// region trace of a whole painting could never do. Red pixels became the body,
// green ones the stalk, and the stalk is drawn second because it crosses in
// front of the shoulder.
const PEPPER_BODY = 'M7.78 5.08 L9.07 5.20 L9.58 5.39 L10.36 6.02 L11.37 5.55 L12.31 5.51 L11.96 6.37 L11.45 6.92 L10.75 7.19 L9.93 7.11 L9.81 7.39 L9.42 7.70 L10.63 8.17 L12.59 7.62 L14.62 7.54 L14.81 7.31 L14.23 7.15 L13.99 6.84 L14.15 5.71 L14.81 5.82 '
  + 'L15.32 5.51 L16.22 5.28 L17.24 5.32 L17.94 5.51 L18.96 6.18 L19.78 6.49 L20.13 6.80 L20.64 7.62 L20.91 8.44 L21.07 10.51 L20.76 12.98 L19.50 18.80 L19.11 20.25 L18.21 21.54 L16.69 22.48 L15.21 22.71 L14.62 23.45 L13.49 24.00 L10.16 23.84 L9.54 23.53 '
  + 'L9.15 23.10 L8.13 23.02 L7.31 22.63 L6.64 22.16 L5.94 21.42 L4.93 19.66 L3.56 14.66 L3.01 12.23 L2.93 10.08 L3.28 8.33 L3.99 6.84 L5.08 6.02 L5.67 5.94 L6.57 5.39Z ';
const PEPPER_STALK = 'M17.75 0.00 L18.37 0.04 L18.84 0.23 L19.50 0.90 L19.50 1.72 L19.19 2.58 L18.80 2.89 L17.98 2.85 L17.39 2.62 L17.00 2.15 L16.10 2.46 L15.40 3.13 L14.93 3.83 L14.03 5.79 L13.95 6.92 L14.23 7.23 L14.70 7.39 L12.90 7.54 L12.00 7.70 L10.94 8.09 '
  + 'L10.59 8.09 L9.50 7.70 L9.85 7.47 L9.93 7.19 L10.91 7.23 L11.45 7.00 L12.04 6.37 L12.39 5.63 L12.39 5.28 L13.13 3.71 L14.11 2.35 L15.01 1.45 L15.87 0.82Z ';
// The one lighter plane the deck paints down a pepper's left side. Hand-drawn —
// the art renders it as a specular highlight, which does not trace.
const PEPPER_FACET = 'M7.4 7.8C5.5 9.8 4.7 12.3 4.9 15.2 5.1 18.1 5.9 20.4 6.9 22.1'
  + ' 5.9 18 6 12.1 7.4 7.8Z';

// Must match --deck-parchment in stats.css: the rosette is drawn by JS, so the
// one colour the SVG needs is repeated here rather than read from the token.
// (A var() inside an SVG presentation attribute is not safe on every phone.)
const DECK_PARCHMENT = '#f5f1e1';

// Sampled straight off the ribbon art. The stalk green is the one colour that
// does not follow the badge hue — every other part of the ribbon recolours, and
// the stem staying green is what keeps fifteen of them reading as peppers. The
// taupe is the under-layer the art shows between the outer pleats and the pepper.
const STALK_GREEN = '#6f9335';
const RIBBON_TAUPE = '#a69988';
const RIBBON_TAUPE_DARK = '#877664';
// The art's white sticker keyline, which is what stops pleat, tail and face from
// running into one another. On the parchment card it also outlines the whole thing.
const RIBBON_EDGE = '#ffffff';

// Mix a hex toward white (amt > 0) or black (amt < 0). The rosette needs two
// shades of each badge hue for its pleats; this makes the second one.
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [n >> 16 & 255, n >> 8 & 255, n & 255].map(function (v) {
    const x = amt < 0 ? v * (1 + amt) : v + (255 - v) * amt;
    return ('0' + Math.max(0, Math.min(255, Math.round(x))).toString(16)).slice(-2);
  });
  return '#' + ch.join('');
}

// A five-petal flower in the deck's manner, in the glyphs' own 24x24 box. The
// colours come through as the "C"/"P" placeholders, so it substitutes like any
// other glyph markup. `r` is the outer reach, petal tip to centre.
function flowerAt(cx, cy, r) {
  let s = '<g fill="C">';
  for (let i = 0; i < 5; i++) {
    s += '<ellipse cx="' + cx + '" cy="' + (cy - r * 0.567).toFixed(2)
      + '" rx="' + (r * 0.279).toFixed(2) + '" ry="' + (r * 0.433).toFixed(2)
      + '" transform="rotate(' + i * 72 + ' ' + cx + ' ' + cy + ')"/>';
  }
  return s + '</g><circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 0.24).toFixed(2) + '" fill="P"/>';
}

// One entry per key in BADGE_DEFS, so a badge and its art are matched by key and
// nothing has to stay in list order.
//
// `hue` colours the rosette and the glyph; each is a pepper variety from the deck
// and every one clears 3:1 against the pale pepper it is drawn on. It is
// decoration, never meaning — the glyph shape and the title carry that, so a
// reader who cannot separate two ribbons loses nothing.
//
// `g` is the glyph, drawn in a 24x24 box laid over the pepper's body. Two
// placeholders are substituted in: "C" becomes the hue and "P" becomes the
// parchment, which is how a glyph knocks detail back out of its own filled shape
// (the keyhole, the broom's bristle lines). An entry may add `box` to place its
// glyph somewhere other than the default, the way the crown rides high.
const BADGE_ART = {
  // raw
  machine: { hue: '#2f5d35', g: '<path d="M12 3.6V20.4M3.6 12H20.4" fill="none" stroke="C" stroke-width="3.4" stroke-linecap="round"/>' },
  // the crown has to stay ON the pepper: drawn any higher its points cross onto
  // the rosette, which is the same hue, and vanish
  pepperking: { hue: '#8a6a12', box: { scale: 0.76, cx: 32, cy: 31.8 }, g: '<path d="M3.2 15.6 L4.8 4.8 L9.2 9.8 L12 3 L14.8 9.8 L19.2 4.8 L20.8 15.6Z" fill="C"/><path d="M3.6 16.4h16.8v3.4H3.6Z" fill="C"/>' },
  perfectionist: { hue: '#b03220', g: '<circle cx="12" cy="12" r="9.3" fill="none" stroke="C" stroke-width="2"/><circle cx="12" cy="12" r="5" fill="none" stroke="C" stroke-width="2"/><circle cx="12" cy="12" r="1.9" fill="C"/>' },
  ladies: { hue: '#8e2f52', g: '<g fill="C"><ellipse cx="12" cy="6.1" rx="2.9" ry="4.5"/><ellipse cx="12" cy="6.1" rx="2.9" ry="4.5" transform="rotate(72 12 12)"/><ellipse cx="12" cy="6.1" rx="2.9" ry="4.5" transform="rotate(144 12 12)"/><ellipse cx="12" cy="6.1" rx="2.9" ry="4.5" transform="rotate(216 12 12)"/><ellipse cx="12" cy="6.1" rx="2.9" ry="4.5" transform="rotate(288 12 12)"/></g><circle cx="12" cy="12" r="2.5" fill="P"/>' },
  closer: { hue: '#36323f', g: '<path d="M7.6 10.6V7.9a4.4 4.4 0 0 1 8.8 0v2.7" fill="none" stroke="C" stroke-width="2.1"/><rect x="4.9" y="10.2" width="14.2" height="9.8" rx="2.2" fill="C"/><circle cx="12" cy="14.3" r="1.7" fill="P"/><rect x="11.2" y="14.6" width="1.6" height="3.4" rx="0.8" fill="P"/>' },

  // rate
  needle: { hue: '#1d6b4f', g: '<g fill="C"><rect x="3.6" y="13" width="4.2" height="7.2" rx="1.2"/><rect x="9.9" y="9" width="4.2" height="11.2" rx="1.2"/><rect x="16.2" y="4.4" width="4.2" height="15.8" rx="1.2"/></g>' },
  // A table mill, drawn off the real thing: screw finial, onion-domed head, two
  // turned rings at the neck, a WAISTED shaft that pinches in below the neck and
  // flares to the foot, and two more rings round the base. The waist and the dome
  // are what make it a grinder rather than a lamp — a straight taper read as a
  // pawn, a bell and a lampshade in turn. It is far taller than it is wide, so
  // `box` keeps it a touch under the other glyphs' scale rather than over it.
  peppermill: { hue: '#8a5a2b', box: { scale: 0.97, cx: 32, cy: 32 }, g: '<rect x="11.1" y="0.2" width="1.8" height="1.6" rx="0.6" fill="C"/><path d="M7.4 6.3C6.9 3.2 9 1.3 12 1.3S17.1 3.2 16.6 6.3Z" fill="C"/><path d="M7.4 6.3H16.6L15.3 10.3H8.7Z" fill="C"/><path d="M8.7 10.3Q10.4 15.6 7.4 20.6H16.6Q13.6 15.6 15.3 10.3Z" fill="C"/><path d="M7.3 20.6h9.4l0.35 2.9H6.95Z" fill="C"/><g stroke="P" stroke-width="1"><path d="M7.9 7.5h8.2"/><path d="M8.2 9.1h7.6"/><path d="M7.3 21.5h9.4"/><path d="M7.2 22.7h9.6"/></g>' },
  sweeper: { hue: '#4a7a35', g: '<path d="M19 3 L12.6 9.4" fill="none" stroke="C" stroke-width="2.3" stroke-linecap="round"/><path d="M10.9 8.1 L15.9 13.1 L9.1 20.9 L3.1 14.9Z" fill="C"/><path d="M10.4 9.3 L14.7 13.6" stroke="P" stroke-width="1.5"/><g stroke="P" stroke-width="1.1"><path d="M9.2 12.2 L5.4 16.1"/><path d="M11 14 L7.2 17.9"/><path d="M12.8 15.8 L9.6 19.5"/></g>' },
  // three flowers, biggest in front: Ladies' Choice is one flower, and this is
  // the same feat over and over. Stems and a bouquet wrap were tried first and
  // collapsed into a smudge at 40px
  court: { hue: '#5b3a6e', g: flowerAt(12, 6.6, 5.6) + flowerAt(6.2, 16.8, 5.4) + flowerAt(17.8, 16.8, 5.4) },

  // other
  boss: { hue: '#1f3a28', g: '<circle cx="12" cy="3.3" r="2.2" fill="C"/><path d="M12 6.4 L14.2 10.8 L17.7 7.7 L17.2 11.5 L20 10.3 L17.7 16.1 H6.3 L4 10.3 L6.8 11.5 L6.3 7.7 L9.8 10.8Z" fill="C"/><path d="M6 17.2h12l1.1 3.4H4.9Z" fill="C"/>' },
  reliable: { hue: '#3d6b2e', g: '<circle cx="12" cy="12" r="9.3" fill="none" stroke="C" stroke-width="2.2"/><path d="M7.2 12.3 l3.4 3.4 6.3-7.2" fill="none" stroke="C" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' },
  cannon: { hue: '#a84a16', g: '<g transform="rotate(-12 12 12)"><rect x="4.2" y="4.2" width="15.6" height="15.6" rx="3.6" fill="none" stroke="C" stroke-width="2.1"/><g fill="C"><circle cx="9" cy="9" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="15" cy="15" r="1.6"/></g></g>' },
  wall: { hue: '#8c3b22', g: '<g fill="none" stroke="C" stroke-width="1.9" stroke-linejoin="round"><rect x="3.2" y="5.2" width="17.6" height="13.6" rx="1.4"/><path d="M3.2 9.7h17.6M3.2 14.3h17.6M12 5.2v4.5M7.6 9.7v4.6M16.4 9.7v4.6M12 14.3v4.5"/></g>' },
  sandbag: { hue: '#4f5a6e', g: '<g fill="none" stroke="C" stroke-linecap="round" stroke-linejoin="round"><path d="M12.4 3.6h7.2l-7.2 7.6h7.2" stroke-width="2.1"/><path d="M4.6 13.1h6l-6 6.2h6" stroke-width="1.9"/></g>' },
  comeback: { hue: '#a9560c', g: '<path d="M3.4 16.8 L8.2 10.8 L11.6 14 L18.8 5.8" fill="none" stroke="C" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M14.2 5.4h5.2v5.2" fill="none" stroke="C" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' }
};

// --- the rosette --------------------------------------------------------------
// Geometry of the ribbon, in the 64x82 box every badge is drawn in. CX/CY is the
// rosette centre; the tails hang from it and the pleats ring it.
const ROS = {
  cx: 32, cy: 30,
  pleats: 18,
  outerR: 23.4, outerLobe: 4.4,   // tips land at 27.8
  innerR: 18.6, innerLobe: 3.0,   // the taupe layer, half a pleat out of phase
  faceR: 16.2,
  tailLean: 19, tailHalf: 7.6, tailTop: 30, tailEnd: 79, tailNotch: 9
};

// One ring of the rosette: a pie wedge per pleat plus a rounded lobe on the end of
// each, the two shades alternating so the thing reads as folded paper. `phase`
// turns the ring half a pleat so the layer behind peeks out between the pleats in
// front. `pad` grows every piece by the same amount, which is how the white
// keyline is drawn — the identical ring, fattened, underneath.
function rosetteRing(r, lobe, a, b, phase, pad) {
  const step = Math.PI * 2 / ROS.pleats;
  const R = r + pad;
  let s = '';
  for (let i = 0; i < ROS.pleats; i++) {
    const t0 = phase + i * step, t1 = t0 + step;
    const col = pad ? RIBBON_EDGE : (i % 2 ? b : a);
    s += '<path fill="' + col + '" d="M' + ROS.cx + ' ' + ROS.cy
      + 'L' + (ROS.cx + Math.cos(t0) * R).toFixed(2) + ' ' + (ROS.cy + Math.sin(t0) * R).toFixed(2)
      + 'A' + R.toFixed(2) + ' ' + R.toFixed(2) + ' 0 0 1 '
      + (ROS.cx + Math.cos(t1) * R).toFixed(2) + ' ' + (ROS.cy + Math.sin(t1) * R).toFixed(2) + 'Z"/>'
      + '<circle fill="' + col + '" r="' + (lobe + pad).toFixed(2)
      + '" cx="' + (ROS.cx + Math.cos(t0 + step / 2) * r).toFixed(2)
      + '" cy="' + (ROS.cy + Math.sin(t0 + step / 2) * r).toFixed(2) + '"/>';
  }
  return s;
}

// One tail: a straight ribbon with a V bitten out of the end, leaned away from
// centre and split down the middle into a lit half and a shaded half.
function rosetteTail(lean, a, b) {
  const h = ROS.tailHalf, x = ROS.cx, y0 = ROS.tailTop, y1 = ROS.tailEnd, v = y1 - ROS.tailNotch;
  const whole = 'M' + (x - h) + ' ' + y0 + 'H' + (x + h) + 'V' + y1 + 'L' + x + ' ' + v
    + 'L' + (x - h) + ' ' + y1 + 'Z';
  return '<g transform="rotate(' + lean + ' ' + ROS.cx + ' ' + ROS.cy + ')">'
    + '<path d="' + whole + '" fill="' + RIBBON_EDGE + '" stroke="' + RIBBON_EDGE
    + '" stroke-width="2.6" stroke-linejoin="round"/>'
    + '<path fill="' + a + '" d="M' + (x - h) + ' ' + y0 + 'H' + x + 'V' + v
    + 'L' + (x - h) + ' ' + y1 + 'Z"/>'
    + '<path fill="' + b + '" d="M' + x + ' ' + y0 + 'H' + (x + h) + 'V' + y1
    + 'L' + x + ' ' + v + 'Z"/>'
    + '</g>';
}

// The card wears the badge's colour too. Each part gets BOTH a light-theme and a
// dark-theme mix of the hue, and the stylesheet picks a set — that way the
// sun/moon switch costs nothing, because no badge has to be drawn again.
function badgeSkin(key) {
  const art = BADGE_ART[key];
  if (!art) return '';
  const h = art.hue;
  return ' style="--badge-hue:' + h
    + ';--badge-face-l:' + shade(h, 0.88) + ';--badge-face-d:' + shade(h, -0.52)
    + ';--badge-edge-l:' + shade(h, 0.52) + ';--badge-edge-d:' + shade(h, 0.2)
    + ';--badge-plate-l:' + h + ';--badge-plate-d:' + shade(h, 0.46) + '"';
}

// The rosette all fifteen badges share. Back to front: tails, the pleated ring in
// the badge's hue, the taupe layer showing through behind it, the pepper, and the
// glyph on the pepper's face. Everything but the stalk is mixed from `hue`, so a
// badge still declares exactly one colour.
//
// PEP places the pepper: its 24x24 box, blown up and centred so it covers the
// rosette the way the art does. GLYPH sits on the body, which is lower than the
// box centre because the stalk takes up the top of it.
const PEP = { scale: 1.74, cx: 32, cy: 27.5 };
const GLYPH = { scale: 0.92, cx: 32, cy: 32.5 };

function inBox(spec) {
  return 'translate(' + spec.cx + ' ' + spec.cy + ') scale(' + spec.scale + ') translate(-12 -12)';
}

function badgeMedal(key) {
  const art = BADGE_ART[key];
  if (!art) return '';
  const c = art.hue;
  const step = Math.PI * 2 / ROS.pleats;
  const pep = inBox(PEP);
  const glyph = art.g
    .split('"C"').join('"' + c + '"')
    .split('"P"').join('"' + DECK_PARCHMENT + '"');
  return '<svg class="badge-medal" viewBox="0 0 64 82" aria-hidden="true" focusable="false">'
    + rosetteTail(ROS.tailLean, c, shade(c, 0.18))
    + rosetteTail(-ROS.tailLean, c, shade(c, 0.18))
    + rosetteRing(ROS.outerR, ROS.outerLobe, c, shade(c, -0.22), -Math.PI / 2, 1.3)
    + rosetteRing(ROS.outerR, ROS.outerLobe, c, shade(c, -0.22), -Math.PI / 2, 0)
    + rosetteRing(ROS.innerR, ROS.innerLobe, RIBBON_TAUPE, RIBBON_TAUPE_DARK, -Math.PI / 2 + step / 2, 0)
    // body first, then the stalk over its shoulder — each laid on its own white
    // keyline, which is what the sticker art uses to separate them
    + '<g transform="' + pep + '">'
    + '<path d="' + PEPPER_BODY + '" fill="' + RIBBON_EDGE + '" stroke="' + RIBBON_EDGE
    + '" stroke-width="1.5" stroke-linejoin="round"/>'
    + '<path d="' + PEPPER_BODY + '" fill="' + shade(c, 0.6) + '"/>'
    + '<path d="' + PEPPER_FACET + '" fill="' + shade(c, 0.74) + '"/>'
    + '<path d="' + PEPPER_STALK + '" fill="' + RIBBON_EDGE + '" stroke="' + RIBBON_EDGE
    + '" stroke-width="1.5" stroke-linejoin="round"/>'
    + '<path d="' + PEPPER_STALK + '" fill="' + STALK_GREEN + '"/>'
    + '</g>'
    + '<g transform="' + inBox(art.box || GLYPH) + '">' + glyph + '</g>'
    + '</svg>';
}

const BADGE_DEFS = [
  // --- raw totals -----------------------------------------------------------
  { key: 'machine', group: 'raw', title: 'Point Machine', blurb: 'Best point differential', metric: function (c) { return c.pointDiff; }, fmt: signed, detail: GAMES_DETAIL },
  { key: 'pepperking', group: 'raw', title: 'Pepper King', blurb: 'Most peppers made', metric: function (c) { return c.peppers.m; }, fmt: function (v) { return v; }, need: function (c) { return c.peppers.m > 0; }, detail: GAMES_DETAIL },
  { key: 'perfectionist', group: 'raw', title: 'Perfectionist', blurb: 'Most perfect hands (all 8 tricks)', metric: function (c) { return c.perfect; }, fmt: function (v) { return v; }, need: function (c) { return c.perfect > 0; }, detail: GAMES_DETAIL },
  { key: 'ladies', group: 'raw', title: 'Ladies’ Choice', blurb: 'Most Ladies bids made', metric: function (c) { return c.ladies.m; }, fmt: function (v) { return v; }, need: function (c) { return c.ladies.m > 0; }, detail: GAMES_DETAIL },
  { key: 'closer', group: 'raw', title: 'The Closer', blurb: 'Most game-winning final rounds', metric: function (c) { return c.closers; }, fmt: function (v) { return v; }, need: function (c) { return c.closers > 0; }, detail: GAMES_DETAIL },

  // --- the same things, per game --------------------------------------------
  { key: 'needle', group: 'rate', title: 'Needle Mover', blurb: 'Best point differential per game', minGames: RATE_BADGE_MIN, metric: function (c) { return c.games ? c.pointDiff / c.games : 0; }, fmt: function (v) { return (v > 0 ? '+' : '') + v.toFixed(1); }, detail: OF_GAMES(function (c) { return signed(c.pointDiff); }) },
  { key: 'peppermill', group: 'rate', title: 'Pepper Grinder', blurb: 'Most peppers made per game', minGames: RATE_BADGE_MIN, metric: function (c) { return c.games ? c.peppers.m / c.games : 0; }, fmt: RATE_FMT, need: function (c) { return c.peppers.m > 0; }, detail: OF_GAMES(function (c) { return c.peppers.m; }) },
  { key: 'sweeper', group: 'rate', title: 'Clean Sweeper', blurb: 'Most perfect hands per game', minGames: RATE_BADGE_MIN, metric: function (c) { return c.games ? c.perfect / c.games : 0; }, fmt: RATE_FMT, need: function (c) { return c.perfect > 0; }, detail: OF_GAMES(function (c) { return c.perfect; }) },
  { key: 'court', group: 'rate', title: 'Court Regular', blurb: 'Most Ladies bids made per game', minGames: RATE_BADGE_MIN, metric: function (c) { return c.games ? c.ladies.m / c.games : 0; }, fmt: RATE_FMT, need: function (c) { return c.ladies.m > 0; }, detail: OF_GAMES(function (c) { return c.ladies.m; }) },

  // --- neither a count nor a per-game rate ----------------------------------
  { key: 'boss', group: 'other', title: 'Table Boss', blurb: 'Best win rate', metric: function (c) { return c.winPct; }, fmt: pct, detail: function (c) { return c.wins + '–' + c.losses; } },
  { key: 'reliable', group: 'other', title: 'Ol’ Reliable', blurb: 'Highest bid success rate', metric: function (c) { return c.successPct; }, fmt: pct, need: function (c) { return c.bids >= 20; }, detail: OF_GAMES(function (c) { return c.bids + ' bids'; }) },
  { key: 'cannon', group: 'other', title: 'Loose Cannon', blurb: 'Highest risk tolerance', metric: function (c) { return c.risk; }, fmt: function (v) { return Math.round(v); }, need: function (c) { return c.bids >= 20; }, detail: OF_GAMES(function (c) { return c.bids + ' bids'; }) },
  { key: 'wall', group: 'other', title: 'Iron Wall', blurb: 'Scupples the most enemy bids', metric: function (c) { return c.setRate; }, fmt: pct, need: function (c) { return c.def.rounds >= 50; }, detail: function (c) { return c.def.sets + ' of ' + c.def.rounds + ' defended'; } },
  { key: 'sandbag', group: 'other', title: 'Sleeper Agent', blurb: 'Most overtricks per made bid (bids low, takes the lot)', metric: function (c) { return c.overtrickRate; }, fmt: function (v) { return v.toFixed(2) + ' pts'; }, need: function (c) { return c.madeNumeric >= 20; }, detail: function (c) { return c.overtricks + ' spare tricks made'; } },
  { key: 'comeback', group: 'other', title: 'Comeback Kid', blurb: 'Clawed back the biggest deficit', metric: function (c) { return c.biggestComeback ? c.biggestComeback.value : 0; }, fmt: function (v) { return v + ' pts'; }, detail: function (c) { return c.biggestComeback ? prettyDate(c.biggestComeback.date) : ''; } }
];

// Order on the page, and the order these are read in. Performance leads because
// a per-game rate is the fairest thing to lead with: it does not simply reward
// whoever has shown up most. Career Totals go last for the same reason, and its
// note no longer says "the same feats" — by then the reader has already met them.
const BADGE_GROUPS = [
  { key: 'rate', title: 'Performance', note: 'Feats of consistent performance over many games. At least ' + RATE_BADGE_MIN + ' games required.' },
  { key: 'other', title: 'Distinction', note: 'One-off records in various categories.' },
  { key: 'raw', title: 'Career Totals', note: 'Cumulative stat totals, so people at the table most often tend to own them.' }
];

function buildBadges(players) {
  const all = Object.keys(players).map(function (n) { return players[n]; });

  const held = {}; // player -> [badge]
  const list = [];
  const groups = { raw: [], rate: [], other: [] };

  BADGE_DEFS.forEach(function (b) {
    const floor = b.minGames || BADGE_MIN;
    const eligible = all.filter(function (c) {
      return c.games >= floor && (b.need ? b.need(c) : true);
    });
    if (!eligible.length) return;
    const winner = eligible.reduce(function (a, c) {
      return b.metric(c) > b.metric(a) ? c : a;
    });
    if (!b.metric(winner)) return;
    const entry = {
      key: b.key, title: b.title, blurb: b.blurb,
      group: b.group || 'other',
      holder: winner.name, value: b.fmt(b.metric(winner)),
      detail: b.detail ? b.detail(winner) : ''
    };
    list.push(entry);
    groups[entry.group].push(entry);
    if (!held[winner.name]) held[winner.name] = [];
    held[winner.name].push(entry);
  });
  return { list: list, groups: groups, held: held };
}

// --- FORMATTING ---------------------------------------------------------------

function pct(v) { return Math.round(v * 100) + '%'; }
function pct1(v) { return (v * 100).toFixed(1) + '%'; }
function signed(v) { return (v > 0 ? '+' : '') + v; }
function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
function streakText(st) {
  const one = st.type === 'W' ? 'win' : 'loss';
  const many = st.type === 'W' ? 'wins' : 'losses';
  return st.length + ' ' + (st.length === 1 ? one : many);
}
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function prettyDate(iso) {
  if (!iso) return '—';
  const parts = String(iso).split('-');
  if (parts.length !== 3) return iso;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return months[parseInt(parts[1], 10) - 1] + ' ' + parseInt(parts[2], 10) + ' ' + parts[0];
}
function monthLabel(key) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const parts = String(key).split('-');
  return months[parseInt(parts[1], 10) - 1] || key;
}
function suitChip(suit) {
  const glyph = SUIT_GLYPH[suit];
  if (!glyph) return escapeHtml(suit); // No Trump carries its own name
  const red = (suit === 'Hearts' || suit === 'Diamonds') ? ' suit-red' : '';
  return '<span class="suit-glyph' + red + '">' + glyph + '</span> ' + escapeHtml(suit);
}

// --- CHART PRIMITIVES --------------------------------------------------------
//
// Deliberately small and dependency-free: CSS meters/bars plus two inline SVGs.
// Marks follow one spec throughout — thin, one accent hue for magnitude, hairline
// axes, values carried as text in ink colours rather than coloured text. Made/set
// is never encoded as a green/red pair (that pair is indistinguishable under
// deuteranopia); success is a single-hue meter and the status colours appear only
// next to a glyph or letter that repeats the meaning.

// A meter: proportion of one whole. Fill is the accent, track a lighter step of
// the same ramp, so the unfilled part still reads as part of the bar.
// Quality bands for a rate: 0-40 poor, 40-60 low, 60-80 mid, 80+ high. The same
// bands everywhere a percentage is drawn — including rates that are bad news for
// the player reading them, such as how often the enemy makes it. A high bar is
// always the same colour, whoever it belongs to.
function levelClass(value) {
  const v = value || 0;
  if (v >= 0.8) return 'lvl-high';
  if (v >= 0.6) return 'lvl-mid';
  if (v >= 0.4) return 'lvl-low';
  return 'lvl-poor';
}

// A rate, 0-1, colour-coded by band. The colour is redundant with the fill length
// and the percentage printed beside it, never the only cue.
function meter(value) {
  const w = Math.max(0, Math.min(1, value || 0)) * 100;
  return '<div class="meter ' + levelClass(value) + '">'
    + '<div class="meter-fill" style="width:' + w.toFixed(1) + '%"></div></div>';
}

// A magnitude bar, scaled against the biggest value in its own list (or against
// a fixed total, where the length is meant to read as a share).
function bar(value, max, cls) {
  const w = max > 0 ? (value / max) * 100 : 0;
  return '<div class="barline' + (cls ? ' ' + cls : '') + '">'
    + '<div class="barline-fill" style="width:' + w.toFixed(1) + '%"></div></div>';
}

function tile(label, value, sub) {
  return '<div class="tile">'
    + '<div class="tile-label">' + escapeHtml(label) + '</div>'
    + '<div class="tile-value">' + value + '</div>'
    + (sub ? '<div class="tile-sub">' + sub + '</div>' : '')
    + '</div>';
}

function hero(value, label) {
  return '<div class="hero"><div class="hero-value">' + value + '</div>'
    + '<div class="hero-label">' + escapeHtml(label) + '</div></div>';
}

function section(title, body, extraClass) {
  return '<section class="panel ' + (extraClass || '') + '">'
    + '<h2 class="panel-title">' + title + '</h2>' + body + '</section>';
}

function emptyNote(text) {
  return '<p class="empty-note">' + escapeHtml(text) + '</p>';
}

// Rounded only on the data end (square at the baseline), per the mark spec.
function topRoundedRect(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h);
  return 'M' + x + ' ' + (y + h)
    + 'V' + (y + rr)
    + 'q0 ' + (-rr) + ' ' + rr + ' ' + (-rr)
    + 'h' + (w - 2 * rr)
    + 'q' + rr + ' 0 ' + rr + ' ' + rr
    + 'V' + (y + h) + 'Z';
}

// Round gridline values: at most `count` steps of 1/2/5 x a power of ten, with the
// top tick the first such step at or above the data — so the scale ends just above
// the tallest column instead of floating well clear of it.
function niceTicks(max, count, integer) {
  count = count || 6;
  const hi = max > 0 ? max : 1;
  let raw = hi / count;
  // Counts of things have no half-steps: never offer a gridline at 2.5 games.
  if (integer && raw < 1) raw = 1;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const steps = [1, 2, 5, 10];
  let step = 10 * mag;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i] * mag >= raw) { step = steps[i] * mag; break; }
  }
  if (integer) step = Math.max(1, Math.round(step));
  const top = Math.ceil(hi / step) * step;
  const out = [];
  for (let v = 0; v <= top + step * 1e-9; v += step) {
    out.push(Math.round(v * 1000) / 1000);
  }
  return out;
}

// Monthly activity columns, with a gridline per round value so every bar can be
// read off the scale (labelling only the peak left the rest unreadable). Height
// includes the x-axis band so the card never grows its own scrollbar.
function columnChart(rows, opts) {
  opts = opts || {};
  if (!rows.length) return emptyNote('No games yet.');
  const W = 560, H = 150, PAD_L = 26, PAD_R = 4, AXIS = 18, TOP = 10;
  const plotH = H - AXIS - TOP;
  const band = (W - PAD_L - PAD_R) / rows.length;
  const barW = Math.min(24, band - 8);
  const dataMax = Math.max.apply(null, rows.map(function (r) { return r.value; })) || 1;
  const ticks = niceTicks(dataMax, 6, true);
  const max = ticks[ticks.length - 1] || 1;
  const y = function (v) { return TOP + plotH - (v / max) * plotH; };

  let svg = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" '
    + 'aria-label="' + escapeHtml(opts.aria || 'Games per month') + '">';

  // Gridlines first, so the columns sit on top of them.
  ticks.forEach(function (t) {
    const ty = y(t);
    svg += '<line x1="' + PAD_L + '" y1="' + ty.toFixed(1) + '" x2="' + (W - PAD_R)
      + '" y2="' + ty.toFixed(1) + '" class="' + (t === 0 ? 'axis-line' : 'grid-line') + '" />';
    svg += '<text x="' + (PAD_L - 6) + '" y="' + (ty + 3.5).toFixed(1)
      + '" class="axis-text" text-anchor="end">' + t + '</text>';
  });

  rows.forEach(function (r, i) {
    const h = (r.value / max) * plotH;
    const x = PAD_L + i * band + (band - barW) / 2;
    svg += '<g><title>' + escapeHtml(r.label + ': ' + plural(r.value, 'game')) + '</title>'
      + '<path d="' + topRoundedRect(x, y(r.value), barW, Math.max(h, 1), 4) + '" class="col" />'
      + '</g>';
    svg += '<text x="' + (x + barW / 2) + '" y="' + (H - 5) + '" class="axis-text" '
      + 'text-anchor="middle">' + escapeHtml(r.short) + '</text>';
  });
  svg += '</svg>';
  return svg;
}

// Running point differential across every game played, with a zero baseline.
function sparkline(series) {
  if (!series || series.length < 2) return emptyNote('Needs a couple of games first.');
  const W = 560, H = 120, PAD = 6, TOP = 14, BOT = 14;
  const plotH = H - TOP - BOT;
  const max = Math.max.apply(null, series), min = Math.min.apply(null, series);
  const hi = Math.max(max, 0), lo = Math.min(min, 0);
  const span = (hi - lo) || 1;
  const x = function (i) { return PAD + (i / (series.length - 1)) * (W - 2 * PAD); };
  const y = function (v) { return TOP + (hi - v) / span * plotH; };

  let d = '';
  series.forEach(function (v, i) { d += (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); });

  const last = series[series.length - 1];
  const zeroY = y(0).toFixed(1);
  const labelLeft = x(series.length - 1) > W - 60;

  let svg = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" '
    + 'aria-label="Running point differential over ' + series.length + ' games">';
  svg += '<line x1="' + PAD + '" y1="' + zeroY + '" x2="' + (W - PAD) + '" y2="' + zeroY
    + '" class="axis-line" />';
  svg += '<path d="' + d + '" class="spark-line" />';
  svg += '<circle cx="' + x(series.length - 1).toFixed(1) + '" cy="' + y(last).toFixed(1)
    + '" r="4.5" class="spark-dot" />';
  svg += '<text x="' + (labelLeft ? x(series.length - 1) - 10 : x(series.length - 1) + 10).toFixed(1)
    + '" y="' + (y(last) - 10).toFixed(1) + '" class="mark-text" text-anchor="'
    + (labelLeft ? 'end' : 'start') + '">' + signed(last) + '</text>';
  svg += '</svg>';
  return svg;
}

// One whole split in two: the tall segmented bar (28px, share printed inside).
function segmentedBar(parts) {
  const total = parts.reduce(function (a, p) { return a + p.value; }, 0) || 1;
  let html = '<div class="segbar">';
  parts.forEach(function (p) {
    if (!p.value) return;
    const share = Math.round((p.value / total) * 100);
    html += '<div class="segbar-part ' + p.cls + '" style="flex:' + p.value + '" '
      + 'title="' + escapeHtml(p.label + ': ' + p.value + ' (' + share + '%)') + '">'
      + '<span class="segbar-text">' + share + '%</span></div>';
  });
  html += '</div><div class="segbar-legend">';
  parts.forEach(function (p) {
    html += '<span class="legend-item"><span class="legend-swatch ' + p.cls + '"></span>'
      + escapeHtml(p.label) + ' <strong>' + p.value + '</strong></span>';
  });
  html += '</div>';
  return html;
}

// Bid / suit breakdown as a table with a meter in the last column: the chart and
// its table view are the same object.
function breakdownTable(rows, firstHeading, opts) {
  opts = opts || {};
  if (!rows.length) return emptyNote(opts.empty || 'Nothing recorded yet.');
  // The share bar is scaled against the TOTAL, not the biggest row, so its length
  // reads as "this fraction of every bid" rather than "relative to the winner".
  const total = rows.reduce(function (a, r) { return a + r.count; }, 0);
  let html = '<table class="table table-sm breakdown align-middle mb-0"><thead><tr>'
    + '<th>' + escapeHtml(firstHeading) + '</th>'
    + '<th class="num">' + escapeHtml(opts.countHeading || 'Taken') + '</th>'
    + '<th class="share-col">' + escapeHtml(opts.shareHeading || 'Share') + '</th>'
    + '<th class="meter-col">' + escapeHtml(opts.rateHeading || 'Made') + '</th>'
    + (opts.extraHeading ? '<th class="num">' + escapeHtml(opts.extraHeading) + '</th>' : '')
    + '</tr></thead><tbody>';
  rows.forEach(function (r) {
    const share = total ? r.count / total : 0;
    html += '<tr><th scope="row">' + r.label + '</th>'
      + '<td class="num"><span class="num-text">' + r.count + '</span></td>'
      + '<td class="share-col">' + bar(r.count, total)
      + '<span class="num-text">' + pct1(share) + '</span></td>'
      + '<td class="meter-col">' + meter(r.rate)
      + '<span class="num-text">' + pct(r.rate) + '</span></td>'
      + (opts.extraHeading
        ? '<td class="num"><span class="num-text">' + (r.extra == null ? '—' : r.extra) + '</span></td>'
        : '')
      + '</tr>';
  });
  return html + '</tbody></table>';
}

function bidRows(bucket) {
  return BID_ORDER.filter(function (b) { return bucket[b] && bucket[b].a; })
    .map(function (b) {
      const e = bucket[b];
      return { key: b, label: escapeHtml(b), count: e.a, rate: e.m / e.a };
    });
}

function suitRows(bucket) {
  return SUIT_ORDER.filter(function (s) { return bucket[s] && bucket[s].a; })
    .map(function (s) {
      const e = bucket[s];
      return { key: s, label: suitChip(s), count: e.a, rate: e.m / e.a };
    });
}

// Newest first: the left-hand dot is the last game played, so the run you are
// currently on reads from the start of the line rather than the end of it.
function formDots(form) {
  if (!form.length) return emptyNote('No games yet.');
  return '<div class="form-dots">' + form.slice().reverse().map(function (g) {
    return '<span class="dot dot-' + (g.won ? 'win' : 'loss') + '" title="'
      + escapeHtml(prettyDate(g.date) + ' — ' + (g.won ? 'win' : 'loss')) + '">'
      + (g.won ? 'W' : 'L') + '</span>';
  }).join('') + '</div>';
}

function personLine(label, p, kind) {
  if (!p) return '<div class="person"><span class="person-label">' + escapeHtml(label)
    + '</span><span class="person-name">—</span></div>';
  const record = kind === 'partner'
    ? (p.w + '–' + p.l + ' together')
    : (p.w + '–' + p.l + ' against');
  return '<div class="person">'
    + '<span class="person-label">' + escapeHtml(label) + '</span>'
    + '<span class="person-name">' + escapeHtml(p.name) + '</span>'
    + '<span class="person-sub">' + record + (p.thin ? ' <span class="thin-tag">thin sample</span>' : '') + '</span>'
    + '</div>';
}

function recordLine(icon, label, rec, unit) {
  if (!rec) return '';
  return '<div class="record">'
    + '<span class="record-icon" aria-hidden="true">' + icon + '</span>'
    + '<span class="record-value">' + rec.value + (unit ? ' ' + unit : '') + '</span>'
    + '<span class="record-label">' + escapeHtml(label) + '</span>'
    + '<span class="record-sub">' + escapeHtml(rec.label || rec.foes || '') + ' · ' + prettyDate(rec.date) + '</span>'
    + '</div>';
}

// --- VIEWS -------------------------------------------------------------------

function showView(which) {
  $('#view-player').toggleClass('d-none', which !== 'player');
  $('#view-global').toggleClass('d-none', which !== 'global');
  $('#tab-player').toggleClass('active', which === 'player');
  $('#tab-global').toggleClass('active', which === 'global');
  window.scrollTo(0, 0);
}

function renderPlayer() {
  const c = currentUser ? stats.players[currentUser] : null;
  $('#player-name').text(currentUser || 'Pick a player');

  if (!c) {
    $('#player-card').html(emptyNote('No games logged for this player yet.'));
    return;
  }

  let html = '';

  // headline
  html += '<section class="panel panel-hero">'
    + '<div class="hero-row">'
    + hero(pct(c.winPct), 'win rate')
    + '<div class="tile-row">'
    + tile('Record', c.wins + '–' + c.losses, plural(c.games, 'game'))
    + tile('Point +/-', signed(c.pointDiff), 'across all games')
    + tile('Bid success', pct(c.successPct), c.made + ' of ' + c.bids)
    + tile('Risk tolerance', c.risk, 'out of 100')
    + '</div></div>'
    + '<p class="panel-foot">First game ' + prettyDate(c.first) + ' · last game '
    + prettyDate(c.last)
    + (c.rookie ? ' · <span class="rookie-tag">rookie</span>' : '') + '</p>'
    + '</section>';

  // As on the global page, each panel is built on its own and assembled by ORDER
  // at the end — rearranging the card means moving a name in that list.
  const panel = {};

  // The SAME cards as the global hall of fame, minus the repeated holder name.
  const held = stats.badges.held[c.name] || [];
  panel.titles = held.length
    ? section('Titles held',
      '<div class="badge-grid">' + badgeCards(held, { hideHolder: true }) + '</div>')
    : '';

  // recent performance — the last RECENT_GAMES games only
  panel.recent = section('Recent performance', '<div class="tile-row">'
    + tile('Win rate', c.recent.games ? pct(c.recent.winPct) : '—',
      c.recent.wins + '–' + c.recent.losses)
    + tile('Point +/-', signed(c.recent.pointDiff), 'over these games')
    + tile('Bid success', c.recent.bids ? pct(c.recent.successPct) : '—',
      c.recent.made + ' of ' + c.recent.bids)
    + '</div>'
    + '<h3 class="sub-title">Last ' + plural(c.form.length, 'game') + ', newest first</h3>'
    + formDots(c.form));

  // streaks — career-long, so they live apart from the recent window
  panel.streaks = section('Streaks', '<div class="tile-row">'
    + tile('Current streak', c.streak.length ? streakText(c.streak) : '—',
      'as of ' + prettyDate(c.last))
    + tile('Longest win streak', c.longestWin, 'games in a row')
    + tile('Longest losing streak', c.longestLoss, 'games in a row')
    + '</div>');

  panel.bidding = section('Bidding', '<div class="tile-row">'
    + tile('Bids taken', c.bids, pct(c.successPct) + ' made')
    + tile('Average bid', c.avgBid ? c.avgBid.toFixed(1) : '—', 'tricks called')
    + tile('Perfect hands', c.perfect, 'all 8 tricks')
    + tile('Points per bid', c.pointsPerBid.toFixed(1), 'net, for your team')
    + '</div>'
    + '<h3 class="sub-title">By bid value</h3>'
    + breakdownTable(bidRows(c.byBid), 'Bid', { empty: 'This player has never taken a bid.' }));

  panel.suits = section('Suits', '<div class="tile-row">'
    + tile('Favourite suit', c.favSuit ? suitChip(c.favSuit) : '—', 'most often called')
    + tile('No Trump', c.bySuit['No Trump'] ? c.bySuit['No Trump'].a : 0, 'bids')
    + tile('Ladies', c.ladies.a, c.ladies.a ? c.ladies.m + ' made' : 'never tried')
    + '</div>'
    + '<h3 class="sub-title">By suit called</h3>'
    + breakdownTable(suitRows(c.bySuit), 'Suit', { empty: 'No bids yet.' }));

  panel.peppers = section('Peppers', '<div class="tile-row">'
    + tile('Small peppers', c.smallPepper.m + ' / ' + c.smallPepper.a, 'made / tried')
    + tile('Big peppers', c.bigPepper.m + ' / ' + c.bigPepper.a, 'made / tried')
    + tile('Pepper success', c.peppers.a ? pct(c.pepperPct) : '—', c.peppers.a + ' attempts')
    + '</div>'
    + (c.peppers.a ? '<h3 class="sub-title">Pepper success rate</h3>' + meter(c.pepperPct)
      + '<span class="num-text">' + c.peppers.m + ' of ' + c.peppers.a + '</span>' : ''));

  panel.clutch = section('Clutch &amp; endgame', '<div class="tile-row">'
    + tile('Bids with 40+ on the board', c.clutch.a, c.clutch.a ? pct(c.clutchPct) + ' made' : 'none yet')
    + tile('Games closed out', c.closers, 'made the deciding play')
    + tile('Close games', c.closeGames.w + '–' + (c.closeGames.g - c.closeGames.w),
      (c.closeGames.g ? pct(c.closeGames.w / c.closeGames.g) + ' win rate ' : '')
      + 'in games decided by 10 or less points')
    + '</div>'
    + (c.clutch.a ? '<h3 class="sub-title">Success under pressure vs overall</h3>'
      + '<div class="compare-row"><span class="compare-label">With 40+ showing</span>'
      + meter(c.clutchPct) + '<span class="num-text">' + pct(c.clutchPct) + '</span></div>'
      + '<div class="compare-row"><span class="compare-label">All bids</span>'
      + meter(c.successPct) + '<span class="num-text">' + pct(c.successPct) + '</span></div>' : ''));

  panel.defence = section('Defence', '<div class="tile-row">'
    + tile('Enemy bids defended', c.def.rounds, c.def.sets + ' scuppled')
    + tile('Set rate', c.def.rounds ? pct(c.setRate) : '—', 'of enemy bids')
    + tile('Points taken off them', signed(c.def.stolen), 'on scuppled bids')
    + '</div>'
    + '<h3 class="sub-title">How often the enemy makes it, by suit</h3>'
    + breakdownTable(suitRows(c.def.bySuit), 'Enemy suit',
      { countHeading: 'Faced', rateHeading: 'They made', empty: 'No enemy bids faced yet.' }));

  panel.greed = section('Greed &amp; efficiency', '<div class="tile-row">'
    + tile('Overtricks per made bid', c.overtrickRate.toFixed(2), c.overtricks + ' spare tricks')
    + tile('Average tricks taken', c.avgTricks ? c.avgTricks.toFixed(1) : '—', 'when holding the bid')
    + tile('Called vs taken', c.avgBid ? (c.avgBid.toFixed(1) + ' → ' + c.avgTricks.toFixed(1)) : '—',
      'numeric bids only')
    + tile('Points lost on sets', '−' + c.pointsLostOnSets, c.set + ' bids went down')
    + '</div>'
    + '<p class="panel-foot">Overtricks are tricks taken beyond the bid — points that were '
    + 'there for the taking at a higher call.</p>');

  const months = Object.keys(c.byMonth).sort();
  panel.trends = section('Trends', '<h3 class="sub-title">Games per month</h3>'
    + columnChart(months.map(function (m) {
      return { label: m, short: monthLabel(m), value: c.byMonth[m].games };
    }), { aria: 'Games per month for ' + c.name })
    + '<h3 class="sub-title">Running point differential</h3>'
    + sparkline(c.diffSeries)
    + '<p class="panel-foot">Every game played, oldest first. The line is the sum of '
    + 'point differentials — above the baseline means up overall.</p>');

  panel.people = section('People', '<div class="person-grid">'
    + personLine('Best partner', c.people.bestPartner, 'partner')
    + personLine('Toughest partner', c.people.worstPartner, 'partner')
    + personLine('Arch nemesis', c.people.nemesis, 'opponent')
    + personLine('Favourite victim', c.people.victim, 'opponent')
    + personLine('Most games with', c.people.mostWith, 'partner')
    + '</div>'
    + '<h3 class="sub-title">Partners</h3>' + peopleTable(c.people.partnerList, 'Together')
    + '<h3 class="sub-title">Opponents</h3>' + peopleTable(c.people.opponentList, 'Against'));

  panel.highlights = section('Highlights', '<div class="record-grid">'
    + recordLine('🏆', 'biggest win', c.biggestWin, 'pts')
    + recordLine('📈', 'biggest comeback', c.biggestComeback, 'pts down')
    + recordLine('💥', 'worst loss', c.worstLoss, 'pts')
    + recordLine('⏱', 'longest game', c.longestGame, 'rounds')
    + (c.bestBidGame ? recordLine('🃏', 'best night with the bid', c.bestBidGame, 'pts') : '')
    + '</div>'
    + (c.signature ? '<p class="panel-foot">Signature call: <strong>'
      + escapeHtml(c.signature.combo) + '</strong> · ' + c.signature.count + ' times.</p>' : ''));

  const ORDER = [
    'recent', 'titles', 'highlights', 'people', 'bidding', 'suits', 'peppers',
    'defence', 'clutch', 'greed', 'streaks', 'trends'
  ];
  ORDER.forEach(function (key) { html += panel[key]; });

  $('#player-card').html(html);
}

function peopleTable(list, heading) {
  if (!list.length) return emptyNote('Nobody yet.');
  const top = list.slice(0, 8);
  let html = '<table class="table table-sm people align-middle mb-0"><thead><tr>'
    + '<th>Player</th><th class="num">' + escapeHtml(heading) + '</th>'
    + '<th class="num">W–L</th><th class="meter-col">Win rate</th></tr></thead><tbody>';
  top.forEach(function (p) {
    html += '<tr><th scope="row">' + escapeHtml(p.name) + '</th>'
      + '<td class="num">' + p.g + '</td>'
      + '<td class="num">' + p.w + '–' + p.l + '</td>'
      + '<td class="meter-col">' + meter(p.rate) + '<span class="num-text">' + pct(p.rate) + '</span></td></tr>';
  });
  html += '</tbody></table>';
  if (list.length > top.length) {
    html += '<p class="panel-foot">' + (list.length - top.length) + ' more, fewer games each.</p>';
  }
  return html;
}

function renderGlobal() {
  if (!stats) return;
  const g = stats.global;
  let html = '';

  // headline
  html += '<section class="panel panel-hero">'
    + '<div class="hero-row">'
    + hero(g.games, 'games logged')
    + '<div class="tile-row">'
    + tile('Rounds bid', g.rounds, (g.avgRounds).toFixed(1) + ' per game')
    + tile('Players', g.playerCount, 'have taken a seat')
    + tile('Average margin', g.avgMargin.toFixed(1), 'points between winner and loser')
    + tile('Six-handed games', g.sixPlayer, 'of ' + g.games)
    + '</div></div>'
    + '<p class="panel-foot">' + prettyDate(g.first) + ' – ' + prettyDate(g.last)
    + ' · ' + g.points + ' points scored in all</p>'
    + '</section>';

  // Each panel is built on its own and assembled by ORDER below, so rearranging
  // the page is a matter of moving a name in that list.
  const panel = {};

  panel.leaderboards = section('Leaderboards', '<div class="board-controls">'
    + '<select id="board-pick" class="form-select form-select-sm">'
    + BOARDS.map(function (b, i) {
      return '<option value="' + b.key + '"' + (i === 0 ? ' selected' : '') + '>'
        + escapeHtml(b.label) + '</option>';
    }).join('')
    + '</select></div><div id="board-body"></div>');

  // Net points per bid value, on every row. The "highest value" tile keeps a
  // floor of 10 attempts so a freak one-off cannot take the title on a sample of
  // one; the table itself shows them all, with the count beside each.
  const bids = bidRows(g.byBid).map(function (row) {
    const v = g.valueByBid[row.key];
    row.extra = v && v.n ? signed(Number((v.sum / v.n).toFixed(1))) : '—';
    return row;
  });
  const mostCommon = bids.reduce(function (a, r) { return r.count > a.count ? r : a; }, bids[0]);
  const valueRows = BID_ORDER.filter(function (b) {
    return g.valueByBid[b] && g.valueByBid[b].n >= 10;
  }).map(function (b) {
    const v = g.valueByBid[b];
    return { label: b, avg: v.sum / v.n, n: v.n };
  });
  const best = valueRows.length
    ? valueRows.reduce(function (a, r) { return r.avg > a.avg ? r : a; }) : null;

  panel.bids = section('Bid economy', '<div class="tile-row">'
    + tile('Most common bid', mostCommon ? mostCommon.label : '—',
      mostCommon ? mostCommon.count + ' times' : '')
    + tile('Highest value bid', best ? escapeHtml(best.label) : '—',
      best ? signed(Number(best.avg.toFixed(1))) + ' net points per bid' : '')
    + tile('Bids made overall', pct(totalRate(g.byBid)), countAll(g.byBid) + ' bids')
    + '</div>'
    + '<h3 class="sub-title">Every bid value</h3>'
    + breakdownTable(bids, 'Bid', {
      countHeading: 'Times bid', shareHeading: 'Share of all bids',
      rateHeading: 'Made', extraHeading: 'Net points'
    }));

  panel.suits = section('Suits', '<h3 class="sub-title">Every suit called</h3>'
    + breakdownTable(suitRows(g.bySuit), 'Suit', {
      countHeading: 'Times bid', shareHeading: 'Share of all bids', rateHeading: 'Made'
    }));

  const r = g.records;
  panel.records = section('Records', '<div class="record-grid">'
    + recordLine('📈', 'biggest comeback', r.comeback, 'pts down')
    + recordLine('💥', 'biggest blowout', r.blowout, 'pts')
    + recordLine('⏱', 'longest game', r.longest, 'rounds')
    + recordLine('⚡', 'shortest game', r.shortest, 'rounds')
    + recordLine('🔥', 'highest combined score', r.highScoring, 'pts')
    + recordLine('🌶', 'most peppers in one game', r.peppers, 'peppers')
    + '</div>');

  // Split so a career total and a per-game rate are never read as the same claim.
  panel.hallOfFame = section('Hall of fame', BADGE_GROUPS.map(function (grp) {
    const list = stats.badges.groups[grp.key] || [];
    if (!list.length) return '';
    return '<h3 class="sub-title">' + escapeHtml(grp.title) + '</h3>'
      + '<p class="group-note">' + escapeHtml(grp.note) + '</p>'
      + '<div class="badge-grid">' + badgeCards(list) + '</div>';
  }).join('')
    + '<p class="panel-foot">Titles need at least ' + BADGE_MIN + ' games played.</p>');

  const months = Object.keys(g.byMonth).sort();
  panel.activity = section('Activity', '<h3 class="sub-title">Games per month</h3>'
    + columnChart(months.map(function (m) {
      return { label: m, short: monthLabel(m), value: g.byMonth[m] };
    }), { aria: 'Games logged per month' }));

  panel.teams = section('Red Team vs Black Team', segmentedBar([
    { label: 'Red wins', value: g.redWins, cls: 'seg-red' },
    { label: 'Black wins', value: g.blackWins, cls: 'seg-black' }
  ]));

  // Who is winning first (leaderboards, titles, records), then how the game gets
  // played (bids, suits), with the two house-level panels last.
  const ORDER = ['leaderboards', 'hallOfFame', 'records', 'bids', 'suits', 'activity', 'teams'];
  ORDER.forEach(function (key) { html += panel[key]; });

  $('#global-card').html(html);
  $('#board-pick').on('change', function () { renderBoard($(this).val()); });
  renderBoard(BOARDS[0].key);
}

function totalRate(bucket) {
  let a = 0, m = 0;
  Object.keys(bucket).forEach(function (k) { a += bucket[k].a; m += bucket[k].m; });
  return a ? m / a : 0;
}
// SHARED: these cards are the one badge rendering, used by BOTH the global hall
// of fame and a player's "Titles held". Restyle them here, in BADGE_ART /
// badgeMedal() above, and in the .badge-card / .badge-* rules — those three
// places and no others. Never fork a second look for one of the two pages.
//
// `hideHolder` is the single permitted difference, and it is content, not style:
// on a player's own card every title is theirs, so printing the name on all of
// them just repeats the heading.
function badgeCards(list, opts) {
  opts = opts || {};
  return list.map(function (b) {
    return '<div class="badge-card"' + badgeSkin(b.key) + '>'
      + badgeMedal(b.key)
      + '<span class="badge-title">' + escapeHtml(b.title) + '</span>'
      + (opts.hideHolder
        ? ''
        : '<span class="badge-holder">' + escapeHtml(b.holder) + '</span>')
      + '<span class="badge-value">' + b.value + '</span>'
      // what the title is FOR, then the arithmetic behind it: "15 / Most Ladies
      // bids made / in 90 games" reads as a sentence, the other order does not
      + '<span class="badge-blurb">' + escapeHtml(b.blurb) + '</span>'
      + (b.detail ? '<span class="badge-detail">' + escapeHtml(b.detail) + '</span>' : '')
      + '</div>';
  }).join('');
}

function countAll(bucket) {
  let a = 0;
  Object.keys(bucket).forEach(function (k) { a += bucket[k].a; });
  return a;
}

function renderBoard(key) {
  const def = BOARDS.filter(function (b) { return b.key === key; })[0] || BOARDS[0];
  let rows = stats.leaderboards[def.key] || [];
  if (regularsOnly) rows = rows.filter(function (r) { return !r.rookie; });
  if (!rows.length) { $('#board-body').html(emptyNote('Nobody qualifies yet.')); return; }

  const top = rows.slice(0, 20);
  const maxAbs = Math.max.apply(null, top.map(function (r) { return Math.abs(r.value); })) || 1;
  // A board of percentages is drawn against a full 100%, not against the leader,
  // so the bar length is the percentage itself and the colour band matches it.
  // Every one of them (win %, bid success, set rate) reads better high.
  const isPct = def.fmt === pct;
  let html = '<table class="table table-sm board align-middle mb-0"><thead><tr>'
    + '<th class="rank">#</th><th>Player</th><th class="num">' + escapeHtml(def.label)
    + '</th><th class="meter-col"></th></tr></thead><tbody>';
  top.forEach(function (r, i) {
    const isMe = r.name === currentUser;
    html += '<tr' + (isMe ? ' class="is-me"' : '') + '>'
      + '<td class="rank">' + (i + 1) + '</td>'
      + '<th scope="row">' + escapeHtml(r.name)
      + (r.rookie ? ' <span class="rookie-tag">rookie</span>' : '')
      + '<span class="board-sub">' + escapeHtml(r.sub) + '</span></th>'
      + '<td class="num">' + def.fmt(r.value) + '</td>'
      + '<td class="meter-col">'
      + (isPct ? bar(r.value, 1, levelClass(r.value)) : bar(Math.abs(r.value), maxAbs))
      + '</td></tr>';
  });
  html += '</tbody></table>';
  if (rows.length > top.length) {
    html += '<p class="panel-foot">Showing the top 20 of ' + rows.length + '.</p>';
  }
  $('#board-body').html(html);
}

// --- PLAYER PICKER -----------------------------------------------------------

// Same ordering rule as the scorekeeper name list: most-played-with first, recency
// as the tiebreaker, people never played with at the bottom but still findable.
function sortByCoPlay(names) {
  return names.slice().sort(function (a, b) {
    const sa = coPlayStats[a], sb = coPlayStats[b];
    const ga = sa ? sa.games : 0;
    const gb = sb ? sb.games : 0;
    if (gb !== ga) return gb - ga;
    const la = (sa && sa.lastPlayed) ? sa.lastPlayed : '';
    const lb = (sb && sb.lastPlayed) ? sb.lastPlayed : '';
    if (la !== lb) return lb > la ? 1 : -1;
    return a.localeCompare(b);
  });
}

function pickerNames() {
  const seen = {};
  const names = [];
  // Everyone with a logged game first, then the rest of the roster.
  Object.keys(stats.players).forEach(function (n) { seen[n] = true; names.push(n); });
  roster.forEach(function (n) { if (!seen[n]) { seen[n] = true; names.push(n); } });
  return names;
}

function openPlayerModal() {
  $('#player-search').val('');
  renderPlayerPicker('');
  new bootstrap.Modal('#playerModal').show();
  setTimeout(function () { $('#player-search').trigger('focus'); }, 350);
}

function renderPlayerPicker(filter) {
  const f = (filter || '').toLowerCase();
  const list = $('#player-list').empty();
  const names = sortByCoPlay(pickerNames()).filter(function (n) {
    return n.toLowerCase().indexOf(f) !== -1;
  });
  if (!names.length) {
    list.append('<div class="list-group-item text-muted">No match.</div>');
    return;
  }
  names.forEach(function (n) {
    const c = stats.players[n];
    const active = (n === currentUser) ? ' active' : '';
    const shared = coPlayStats[n] ? coPlayStats[n].games : 0;
    const meta = c
      ? (plural(c.games, 'game') + ' · ' + c.wins + '–' + c.losses)
      : 'no games logged';
    const sharedText = (deviceUser && n !== deviceUser && shared)
      ? ' · ' + shared + ' with you' : '';
    list.append('<button type="button" class="list-group-item list-group-item-action player-option'
      + active + '" data-name="' + escapeHtml(n) + '">'
      + '<span class="pick-name">' + escapeHtml(n) + (n === deviceUser ? ' <span class="you-tag">you</span>' : '') + '</span>'
      + '<span class="pick-meta">' + escapeHtml(meta) + sharedText + '</span>'
      + '</button>');
  });
}

function selectPlayer(name) {
  currentUser = name;
  const modal = bootstrap.Modal.getInstance('#playerModal');
  if (modal) modal.hide();
  renderPlayer();
  renderBoardIfVisible();
  showView('player');
}

// The leaderboard highlights the player on screen, so it follows the switch.
function renderBoardIfVisible() {
  if ($('#board-pick').length) renderBoard($('#board-pick').val());
}
