// DEV-ONLY mock of the Google Apps Script client bridge (`google.script.run`).
// It is loaded ONLY by the local Flask preview (the /app route in app.py) and lets you
// exercise the identity / search / co-play-sort flow without deploying to GAS.
//
// In a real GAS deployment `google` already exists, so this entire block is skipped and
// nothing here ships or runs in production. It is not part of the recombined index.html.
if (typeof google === 'undefined') {
  (function () {
    var SAMPLE_PLAYERS = [
      'Marc', 'Dad', 'Mom', 'Sarah', 'Tom', 'Jerry',
      'Alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank'
    ];

    // Fabricate co-play stats for `me`: descending game counts for the first several
    // players, a couple left at zero so you can see them sink to the bottom (but still
    // be findable via search).
    function coPlayFor(me) {
      var stats = {};
      SAMPLE_PLAYERS
        .filter(function (p) { return p !== me; })
        .forEach(function (p, i) {
          var games = 12 - i * 2;               // 12, 10, 8, ... down to 0 / negative
          if (games > 0) {
            var month = (i % 9) + 1;            // vary the "last played" date a bit
            stats[p] = { games: games, lastPlayed: '2026-' + (month < 10 ? '0' + month : month) + '-15' };
          }
        });
      return { stats: stats, gameCount: 42 };
    }

    // Each access to `google.script.run` returns a fresh runner (matching GAS), and each
    // terminal method captures its own success callback so overlapping calls don't clash.
    function makeRunner() {
      var onSuccess = function () {};
      var onFailure = function () {};
      var runner = {
        withSuccessHandler: function (fn) { onSuccess = fn; return runner; },
        withFailureHandler: function (fn) { onFailure = fn; return runner; },
        getPlayersFromSheet: function () {
          var cb = onSuccess;
          setTimeout(function () { cb(SAMPLE_PLAYERS.slice()); }, 150);
        },
        getCoPlayStats: function (me) {
          var cb = onSuccess;
          setTimeout(function () { cb(coPlayFor(me)); }, 150);
        },
        addNewPlayerToSheet: function (name) {
          var cb = onSuccess;
          if (SAMPLE_PLAYERS.indexOf(name) === -1) SAMPLE_PLAYERS.push(name);
          setTimeout(function () { cb(true); }, 50);
        },
        // Stats dashboard feed. The Flask preview serves the real archive from the
        // "db snapshot" CSVs, so the dashboard previews against production numbers.
        getStatsData: function (knownCount) {
          var cb = onSuccess, fail = onFailure;
          fetch('/dev-data/stats.json')
            .then(function (r) { return r.json(); })
            .then(function (data) {
              if (knownCount && Number(knownCount) === data.gameCount) {
                cb({ unchanged: true, gameCount: data.gameCount });
              } else {
                cb(data);
              }
            })
            .catch(fail);
        },
        getWebAppUrl: function () {
          var cb = onSuccess;
          setTimeout(function () { cb('/dev'); }, 10);
        },
        saveGameData: function (jsonString) {
          var cb = onSuccess;
          console.log('[dev-mock] saveGameData payload:', jsonString);
          setTimeout(function () { cb('Game Saved & Stats Updated! (mock)'); }, 300);
        }
      };
      return runner;
    }

    window.google = { script: { get run() { return makeRunner(); } } };
    console.log('[dev-mock] google.script.run mocked for local preview.');
  })();
}
