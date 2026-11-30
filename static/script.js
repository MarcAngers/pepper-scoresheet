const STORAGE_KEY = 'pepper_game_v1';
      const IDENTITY_KEY = 'pepper_identity_v1'; // this device's player name
      const COPLAY_KEY = 'pepper_coplay_v1';     // cached co-play stats for current identity
      let allPlayers = [];
      let teamLeft = []; // Red
      let teamRight = []; // Black
      let editingSide = '';
      let rowCount = 0;
      let gameLocked = false;
      let savedGameData = null; // Holds parsed local storage
      let savedGamePending = false; // a resume prompt is/was shown this load

      let currentUser = null;  // identity for this device (a player name)
      let webAppUrl = null;    // this deployment URL, for the stats dashboard link
      let coPlayStats = {};    // { name: { games, lastPlayed } } for currentUser

      let currentRowId = null;
      let currentScoringType = '';

      let isRestoring = false;   // true while replaying a saved game (suppresses effects)
      let gameWasOver = false;   // tracks the not-over -> over transition for the celebration

      // The google.script.run bridge only exists when served by Google Apps Script.
      // Guard every call so the UI still works (alphabetical, no identity sync) in
      // local preview or before the backend is deployed.
      function gasAvailable() {
        return typeof google !== 'undefined' && google.script && google.script.run;
      }

      $(document).ready(function() {
        document.getElementById('game-date').valueAsDate = new Date();
        updateDateDisplay();

        // CHECK FOR SAVED GAME first so onPlayersLoaded knows whether a resume
        // prompt is already up (avoids stacking the identity prompt on top of it).
        checkForSavedGame();

        if (gasAvailable()) {
          google.script.run.withSuccessHandler(function(players) {
            allPlayers = players || [];
            onPlayersLoaded();
          }).getPlayersFromSheet();
        }

        updateStatsLink();

        $('#game-date').on('change', updateDateDisplay);

        $('#btn-start-game').click(function() {
          if(!validateTeams()) return;
          // Starting a NEW game means we should clear old storage
          localStorage.removeItem(STORAGE_KEY);
          lockConfig();
          addGameRow();
          saveState(); // Initialize save
        });

        $('#btn-unlock-config').click(unlockConfig);

        // Search inputs (static elements inside the modals).
        $('#player-search').on('input', function() { filterPlayerList($(this).val()); });
        $('#identity-search').on('input', function() { renderIdentityList($(this).val()); });
        // Identity list is rebuilt on filter, so use delegated click handling.
        $('#identity-list').on('click', '.identity-option', function() {
          selectIdentity($(this).attr('data-name'));
        });
      });

      // --- IDENTITY ("who am I" on this device) ---
      function onPlayersLoaded() {
        const stored = localStorage.getItem(IDENTITY_KEY);
        // Drop a stale identity (player renamed/removed in the sheet).
        currentUser = (stored && allPlayers.includes(stored)) ? stored : null;
        if (stored && !currentUser) localStorage.removeItem(IDENTITY_KEY);

        updateIdentityDisplay();
        updateStatsLink();

        if (currentUser) {
          fetchCoPlayStats(currentUser);
          prefillIdentityIntoGame();
        } else if (allPlayers.length && !savedGamePending) {
          // First launch with no identity and nothing to resume: offer to set it.
          openIdentityModal();
        }
      }

      // The stats dashboard is a second page of the same web app (?page=stats). The
      // UI runs in a sandboxed iframe and cannot read the deployment URL off
      // window.location, so the backend hands it over. `me` rides along in the query
      // string because that page may not share this one localStorage origin.
      function updateStatsLink() {
        if (!gasAvailable()) {
          $('#link-stats').attr('href', '/dev/stats' + (currentUser ? '?me=' + encodeURIComponent(currentUser) : ''));
          return;
        }
        if (webAppUrl) { applyStatsLink(); return; }
        google.script.run.withSuccessHandler(function(url) {
          webAppUrl = url;
          applyStatsLink();
        }).getWebAppUrl();
      }

      function applyStatsLink() {
        if (!webAppUrl) return;
        const sep = webAppUrl.indexOf('?') === -1 ? '?' : '&';
        const me = currentUser ? '&me=' + encodeURIComponent(currentUser) : '';
        $('#link-stats').attr('href', webAppUrl + sep + 'page=stats' + me);
      }

      function updateIdentityDisplay() {
        $('#identity-label').text(currentUser ? ('You: ' + currentUser) : 'Set who you are');
      }

      function openIdentityModal() {
        $('#identity-search').val('');
        renderIdentityList('');
        new bootstrap.Modal('#identityModal').show();
      }

      function renderIdentityList(filter) {
        const f = (filter || '').toLowerCase();
        const list = $('#identity-list').empty();
        allPlayers
          .filter(p => p.toLowerCase().includes(f))
          .forEach(p => {
            const safe = escapeHtml(p);
            const active = (p === currentUser) ? ' active' : '';
            list.append(
              `<button type="button" class="list-group-item list-group-item-action identity-option${active}" data-name="${safe}">${safe}</button>`
            );
          });
      }

      function selectIdentity(name) {
        currentUser = name;
        localStorage.setItem(IDENTITY_KEY, name);
        updateIdentityDisplay();
        updateStatsLink();
        const modal = bootstrap.Modal.getInstance('#identityModal');
        if (modal) modal.hide();
        fetchCoPlayStats(name);
        prefillIdentityIntoGame();
      }

      // Drop "me" into Team Red by default when starting fresh. Skipped once the game
      // is locked (started/resumed) or the user has already picked anyone.
      function prefillIdentityIntoGame() {
        if (!currentUser || gameLocked) return;
        if (teamLeft.length > 0 || teamRight.length > 0) return;
        teamLeft = [currentUser];
        $('#display-names-left').text(teamLeft.join(', '));
        $('#label-team-left').text(teamLeft.join('/'));
        validateTeams();
      }

      // --- CO-PLAY STATS (frequency + recency, for sorting the player list) ---
      function fetchCoPlayStats(me) {
        // Show cached order instantly, then revalidate in the background.
        const cached = readCoPlayCache(me);
        if (cached) coPlayStats = cached.stats || {};

        if (!gasAvailable()) return;
        google.script.run
          .withSuccessHandler(function(res) {
            if (!res) return;
            coPlayStats = res.stats || {};
            writeCoPlayCache(me, res);
          })
          .withFailureHandler(function() { /* keep cached/empty order; degrade gracefully */ })
          .getCoPlayStats(me);
      }

      function readCoPlayCache(me) {
        try {
          const raw = localStorage.getItem(COPLAY_KEY);
          if (!raw) return null;
          const obj = JSON.parse(raw);
          return (obj && obj.me === me) ? obj : null;
        } catch (e) { return null; }
      }

      function writeCoPlayCache(me, res) {
        localStorage.setItem(COPLAY_KEY, JSON.stringify({
          me: me, gameCount: res.gameCount, stats: res.stats
        }));
      }

      // Most-frequent co-players first, recency as tiebreaker, then alphabetical.
      // Players never played with (no stats) fall to the bottom but stay in the list.
      function sortByCoPlay(names) {
        return names.slice().sort((a, b) => {
          const sa = coPlayStats[a], sb = coPlayStats[b];
          const ga = sa ? sa.games : 0;
          const gb = sb ? sb.games : 0;
          if (gb !== ga) return gb - ga;
          const la = (sa && sa.lastPlayed) ? sa.lastPlayed : '';
          const lb = (sb && sb.lastPlayed) ? sb.lastPlayed : '';
          if (la !== lb) return lb > la ? 1 : -1; // later ISO date first
          return a.localeCompare(b);
        });
      }

      function filterPlayerList(query) {
        const f = (query || '').toLowerCase();
        $('#player-checkbox-list .player-option').each(function() {
          const name = ($(this).attr('data-name') || '').toLowerCase();
          $(this).toggleClass('d-none', !!f && !name.includes(f));
        });
      }

      function updateDateDisplay() {
        const dateVal = new Date($('#game-date').val());
        $('#current-date-display').text(dateVal.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
      }

      // --- LOCAL STORAGE LOGIC ---
      function checkForSavedGame() {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            try {
                savedGameData = JSON.parse(raw);
                if (savedGameData && savedGameData.rows && savedGameData.rows.length > 0) {
                    $('#resume-date').text(savedGameData.date || 'Unknown Date');
                    savedGamePending = true;
                    new bootstrap.Modal('#resumeModal').show();
                }
            } catch (e) {
                console.error("Save file corrupt", e);
                localStorage.removeItem(STORAGE_KEY);
            }
        }
      }

      function resumeSavedGame() {
        bootstrap.Modal.getInstance('#resumeModal').hide();
        
        if (!savedGameData) return;

        // Restore Teams & Config
        $('#game-date').val(savedGameData.date);
        updateDateDisplay();
        teamLeft = savedGameData.teams.red;
        teamRight = savedGameData.teams.black;
        
        $('#display-names-left').text(teamLeft.join(', '));
        $('#label-team-left').text(teamLeft.length > 0 ? teamLeft.join('/') : 'Red');
        $('#display-names-right').text(teamRight.join(', '));
        $('#label-team-right').text(teamRight.length > 0 ? teamRight.join('/') : 'Black');
        
        lockConfig();

        // Suppress all result/celebration effects while replaying the saved rows.
        isRestoring = true;

        // Restore Rows
        savedGameData.rows.forEach(r => {
            // Add row to DOM
            addGameRow(); // Adds empty row and increments rowCount
            
            // Get the ID of the just-added row
            const rowId = `row-${rowCount}`;
            const row = $(`#${rowId}`);
            
            // Populate Fields
            row.find('.bid-val').val(r.bidVal);
            row.find('.bid-suit').val(r.bidSuit);
            row.find('.bid-player').val(r.bidPlayer);
            row.find('.dealer-select').val(r.dealer); // Restore dealer selection
            
            // Update Visuals based on loaded values
            updateRowVisuals(rowId);
            
            // If row was finished, set result and lock
            if (r.resType) {
                currentRowId = rowId;
                currentScoringType = r.resType;
                finalizeScore(r.resTricks);
            }
        });
        
        // Final recalc to ensure all texts/badges are correct
        recalcDealers(); // Re-run dealer text/dropdown logic
        updateAllScores(); // sets gameWasOver correctly for a resumed, already-won game
        isRestoring = false;
      }

      function clearSaveAndReset() {
        localStorage.removeItem(STORAGE_KEY);
        bootstrap.Modal.getInstance('#resumeModal').hide();
      }

      function saveState() {
        // Build the state object
        const rows = [];
        $('.game-row').each(function() {
            const row = $(this);
            rows.push({
                bidVal: row.find('.bid-val').val(),
                bidSuit: row.find('.bid-suit').val(),
                bidPlayer: row.find('.bid-player').val(),
                dealer: row.find('.dealer-select').val(), // Save raw val even if hidden
                resTricks: row.find('.res-tricks').val(),
                resType: row.find('.res-type').val()
            });
        });

        const state = {
            date: $('#game-date').val(),
            teams: { red: teamLeft, black: teamRight },
            rows: rows
        };

        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      }

      // --- PLAYER & CONFIG LOGIC ---
      // Player names come from user input / the sheet and get injected into HTML
      // template strings below, so escape them to avoid broken markup or injection.
      function escapeHtml(str) {
        return String(str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function openPlayerModal(side) {
        if(gameLocked) return;
        editingSide = side;
        const currentSelection = (side === 'left') ? teamLeft : teamRight;
        const otherSelection = (side === 'left') ? teamRight : teamLeft;
        const list = $('#player-checkbox-list').empty();

        // Order by how often the current user has played with each person.
        const available = allPlayers.filter(p => !otherSelection.includes(p));
        sortByCoPlay(available).forEach(p => {
          const isChecked = currentSelection.includes(p) ? 'checked' : '';
          const safe = escapeHtml(p);
          list.append(`
            <label class="list-group-item player-option" data-name="${safe}">
              <input class="form-check-input me-1" type="checkbox" value="${safe}" ${isChecked}>
              ${safe}
            </label>
          `);
        });

        $('#player-search').val('');
        filterPlayerList('');
        new bootstrap.Modal('#playerModal').show();
      }

      function addNewPlayer() {
        const name = $('#new-player-name').val().trim();
        if(name && !allPlayers.includes(name)) {
          allPlayers.push(name);
          if (gasAvailable()) google.script.run.addNewPlayerToSheet(name);
          const safe = escapeHtml(name);
          $('#player-checkbox-list').prepend(`
            <label class="list-group-item player-option" data-name="${safe}">
              <input class="form-check-input me-1" type="checkbox" value="${safe}" checked>
              ${safe}
            </label>
          `);
          $('#new-player-name').val('');
          filterPlayerList($('#player-search').val());
        }
      }

      function savePlayerSelection() {
        const selected = [];
        $('#player-checkbox-list input:checked').each(function() { selected.push($(this).val()); });
        if (editingSide === 'left') {
          teamLeft = selected;
          $('#display-names-left').text(teamLeft.join(', ') || 'Select...');
          $('#label-team-left').text(teamLeft.length > 0 ? teamLeft.join('/') : 'Red');
        } else {
          teamRight = selected;
          $('#display-names-right').text(teamRight.join(', ') || 'Select...');
          $('#label-team-right').text(teamRight.length > 0 ? teamRight.join('/') : 'Black');
        }
        bootstrap.Modal.getInstance('#playerModal').hide();
        validateTeams();
      }

      function validateTeams() {
        const l = teamLeft.length; const r = teamRight.length;
        const valid = (l >= 2 && l <= 3 && r >= 2 && r <= 3 && l === r);
        $('#btn-start-game').prop('disabled', !valid);
        return valid;
      }

      function lockConfig() {
        gameLocked = true;
        $('#config-panel').addClass('locked-config'); 
        $('#btn-unlock-config').removeClass('d-none');
      }

      function unlockConfig() {
        if(rowCount > 0 && !confirm("Reset game?")) return;
        localStorage.removeItem(STORAGE_KEY); // Clear save if resetting
        location.reload();
      }

      // --- ROW LOGIC ---
      function addGameRow() {
        const lastRow = $('.game-row').last();
        if (lastRow.length > 0 && !lastRow.hasClass('row-locked')) {
            return;
        }

        rowCount++;
        const rowId = `row-${rowCount}`;
        const bidderOptions = [...teamLeft, ...teamRight].map(n => { const s = escapeHtml(n); return `<option value="${s}">${s}</option>`; }).join('');
        // A bid of 2 is only allowed in 6-player games.
        const twoBidOption = (teamLeft.length === 3) ? `<option value="2">2</option>` : '';

        const html = `
          <div class="game-row" id="${rowId}" onclick="editRow('${rowId}')">
            <span class="bid-indicator-badge badge-red d-none">Red Team Bid</span>
            <span class="bid-indicator-badge badge-black d-none">Black Team Bid</span>
            
            <div class="dealer-badge">
                <span>D:</span>
                <select class="dealer-select" onchange="recalcDealers(); saveState();">
                   </select>
                <span class="dealer-text d-none"></span>
            </div>

            <div class="row g-2 align-items-center text-center">
              <div class="col-4">
                <label class="small text-muted d-block">Bid</label>
                <select class="form-select form-select-sm bid-val" onchange="updateRowVisuals('${rowId}'); saveState();">
                  <option value="" selected disabled>-</option>
                  ${twoBidOption}
                  <option value="3">3</option>
                  <option value="4">4</option>
                  <option value="5">5</option>
                  <option value="6">6</option>
                  <option value="7">7</option>
                  <option value="8">8</option>
                  <option value="Small Pepper">Sm Pep</option>
                  <option value="Big Pepper">Big Pep</option>
                </select>
                <div class="locked-text bid-val-text d-none"></div>
              </div>
              <div class="col-4">
                <label class="small text-muted d-block">Suit</label>
                <select class="form-select form-select-sm bid-suit" onchange="updateRowVisuals('${rowId}'); saveState();">
                  <option value="" selected disabled>-</option>
                  <option value="Spades">&#9824; Spades</option>
                  <option value="Hearts">&#9829; Hearts</option>
                  <option value="Diamonds">&#9830; Diamonds</option>
                  <option value="Clubs">&#9827; Clubs</option>
                  <option value="No Trump" hidden>No Trump</option>
                  <option value="Ladies" hidden>Ladies</option>
                </select>
                <div class="locked-text bid-suit-text d-none"></div>
              </div>
              <div class="col-4">
                <label class="small text-muted d-block">Player</label>
                <select class="form-select form-select-sm bid-player" onchange="updateRowVisuals('${rowId}'); saveState();">
                  <option value="" selected disabled>-</option>
                  ${bidderOptions}
                </select>
                <div class="locked-text bid-player-text d-none"></div>
              </div>
            </div>

            <div class="row mt-2 g-2 d-none" id="${rowId}-actions">
              <div class="col-6">
                <button class="btn btn-success btn-action-lg w-100" onclick="handleResult(event, '${rowId}', 'made')">
                  <i class="fas fa-check me-1"></i> Made
                </button>
              </div>
              <div class="col-6">
                <button class="btn btn-danger btn-action-lg w-100" onclick="handleResult(event, '${rowId}', 'set')">
                  <i class="fas fa-times me-1"></i> Scuppled
                </button>
              </div>
            </div>
            
            <div class="mt-2 text-center d-none" id="${rowId}-history">
              <div class="running-score-badge">
                 <span class="text-team-red" id="${rowId}-hist-left">0</span>
                 <span class="mx-2 text-muted">vs</span>
                 <span class="text-team-black" id="${rowId}-hist-right">0</span>
              </div>
            </div>

            <input type="hidden" class="res-tricks" value="">
            <input type="hidden" class="res-type" value="">
          </div>
        `;
        
        $('#game-rows-container').append(html);
        
        recalcDealers();
        saveState(); // Save after adding new row
        
        document.getElementById(rowId).scrollIntoView({behavior: "smooth", block: "center"});
      }
      
      // --- DEALER LOGIC ---
      function recalcDealers() {
        const rows = $('.game-row');
        const totalPlayers = teamLeft.length + teamRight.length;
        const is6Player = (totalPlayers === 6);
        
        let redOrder = [];
        let blackOrder = [];
        
        const lockInCount = is6Player ? 4 : 2; 
        
        rows.each(function(index) {
             const row = $(this);
             const select = row.find('.dealer-select');
             const textSpan = row.find('.dealer-text');
             const currentVal = select.val();
             
             if (index < lockInCount) {
                let allowedPlayers = [];
                let forcedTeam = null; 

                if (index === 0) {
                    allowedPlayers = [...teamLeft, ...teamRight];
                    if (currentVal) {
                        if (teamLeft.includes(currentVal)) redOrder.push(currentVal);
                        else blackOrder.push(currentVal);
                    }
                } else {
                    const prevRow = rows.eq(index-1);
                    const prevDealer = prevRow.find('.dealer-select').val() || prevRow.find('.dealer-text').text();
                    
                    if (prevDealer) {
                        const prevIsRed = teamLeft.includes(prevDealer);
                        forcedTeam = prevIsRed ? 'black' : 'red';
                        
                        const teamRoster = (forcedTeam === 'red') ? teamLeft : teamRight;
                        const alreadyOrdered = (forcedTeam === 'red') ? redOrder : blackOrder;
                        
                        allowedPlayers = teamRoster.filter(p => !alreadyOrdered.includes(p));
                    } else {
                         allowedPlayers = [];
                    }
                    
                    if (currentVal && allowedPlayers.includes(currentVal)) {
                        if (forcedTeam === 'red') redOrder.push(currentVal);
                        else blackOrder.push(currentVal);
                    } else if (currentVal && !allowedPlayers.includes(currentVal)) {
                        select.val(''); 
                    }
                }

                select.removeClass('d-none');
                textSpan.addClass('d-none');
                
                const savedVal = select.val();
                select.empty();
                select.append('<option value="" disabled selected>?</option>');
                
                allowedPlayers.forEach(p => {
                    const s = escapeHtml(p);
                    select.append(`<option value="${s}">${s}</option>`);
                });
                
                if (savedVal && allowedPlayers.includes(savedVal)) {
                    select.val(savedVal);
                }

             } else {
                if (redOrder.length < teamLeft.length) {
                    const remaining = teamLeft.filter(p => !redOrder.includes(p));
                    redOrder = [...redOrder, ...remaining]; 
                }
                if (blackOrder.length < teamRight.length) {
                    const remaining = teamRight.filter(p => !blackOrder.includes(p));
                    blackOrder = [...blackOrder, ...remaining];
                }

                const firstDealer = rows.eq(0).find('.dealer-select').val();
                if (!firstDealer) return; 
                
                const firstIsRed = teamLeft.includes(firstDealer);
                const isRedTurn = (index % 2 === 0) ? firstIsRed : !firstIsRed;
                const teamIndex = Math.floor(index / 2) % (totalPlayers / 2);
                const autoDealer = isRedTurn ? redOrder[teamIndex] : blackOrder[teamIndex];
                
                select.addClass('d-none');
                textSpan.removeClass('d-none').text(autoDealer);
                // Invisibly set value so saveState captures auto-dealers too (optional, but good for restoring)
                select.val(autoDealer); 
             }
        });
      }

      function editRow(rowId) {
        const row = $(`#${rowId}`);
        if (!row.hasClass('row-locked')) return;

        row.removeClass('row-locked row-result-made row-result-scuppled');
        
        row.find('.bid-val').removeClass('d-none');
        row.find('.bid-val-text').addClass('d-none');
        
        row.find('.bid-suit').removeClass('d-none');
        row.find('.bid-suit-text').addClass('d-none');
        
        row.find('.bid-player').removeClass('d-none');
        row.find('.bid-player-text').addClass('d-none');
        
        $(`#${rowId}-actions`).removeClass('d-none');
        
        row.find('.res-type').val(''); 
        updateAllScores();
        saveState(); // Save state (row unlocked) 
      }

      function updateRowVisuals(rowId) {
        const row = $(`#${rowId}`);
        const bidVal = row.find('.bid-val').val();
        const suitSelect = row.find('.bid-suit');
        const suitVal = suitSelect.val();
        const player = row.find('.bid-player').val();
        
        let allowNT = false;
        let allowLadies = false;
        
        if (["6", "7", "8", "Small Pepper", "Big Pepper"].includes(bidVal)) allowNT = true;
        if (["7", "8", "Small Pepper", "Big Pepper"].includes(bidVal)) allowLadies = true;
        
        const optNT = suitSelect.find('option[value="No Trump"]');
        const optLadies = suitSelect.find('option[value="Ladies"]');
        
        optNT.prop('hidden', !allowNT);
        optLadies.prop('hidden', !allowLadies);
        
        if (suitVal === "No Trump" && !allowNT) suitSelect.val("");
        if (suitVal === "Ladies" && !allowLadies) suitSelect.val("");

        row.removeClass('row-border-red row-border-black');
        row.find('.bid-indicator-badge').addClass('d-none');
        
        if (player) {
          const isTeamLeft = teamLeft.includes(player);
          if (isTeamLeft) {
            row.addClass('row-border-red');
            row.find('.bid-indicator-badge.badge-red').removeClass('d-none');
          } else {
            row.addClass('row-border-black');
            row.find('.bid-indicator-badge.badge-black').removeClass('d-none');
          }
        }

        if (bidVal && suitSelect.val() && player) {
          $(`#${rowId}-actions`).removeClass('d-none');
        } else {
          $(`#${rowId}-actions`).addClass('d-none');
        }
      }

      function handleResult(event, rowId, type) {
        event.stopPropagation();
        currentRowId = rowId;
        currentScoringType = type;
        const bidVal = $(`#${rowId} .bid-val`).val();

        if (type === 'made' && (bidVal === "Small Pepper" || bidVal === "Big Pepper")) {
           finalizeScore(8);
           return;
        }

        let bidNum = parseInt(bidVal);
        if (bidVal === "Small Pepper" || bidVal === "Big Pepper") bidNum = 8;

        $('#scoring-instruction-text').text(`Tricks Taken (Bid was ${bidVal})`);
        
        const container = $('#trick-selector-container').empty();
        
        const start = (type === 'made') ? bidNum : 0;
        const end = (type === 'made') ? 8 : (bidNum - 1);

        for (let i = start; i <= end; i++) {
          container.append(`
            <button class="btn btn-outline-dark btn-lg" style="width: 50px; height: 50px;" onclick="finalizeScore(${i})">${i}</button>
          `);
        }
        new bootstrap.Modal('#scoringModal').show();
      }

      function finalizeScore(tricksTaken) {
        const modalEl = document.getElementById('scoringModal');
        const modal = bootstrap.Modal.getInstance(modalEl);
        if (modal) modal.hide();

        const row = $(`#${currentRowId}`);
        
        row.find('.res-tricks').val(tricksTaken);
        row.find('.res-type').val(currentScoringType);

        row.addClass('row-locked');
        if(currentScoringType === 'made') {
            row.addClass('row-result-made');
        } else {
            row.addClass('row-result-scuppled');
        }
        $(`#${currentRowId}-actions`).addClass('d-none');
        
        const bidVal = row.find('.bid-val').val();
        const suitText = row.find('.bid-suit option:selected').text();
        const player = row.find('.bid-player').val();

        row.find('.bid-val').addClass('d-none');
        row.find('.bid-val-text').html(bidVal).removeClass('d-none');
        
        row.find('.bid-suit').addClass('d-none');
        row.find('.bid-suit-text').html(suitText).removeClass('d-none');
        
        row.find('.bid-player').addClass('d-none');
        row.find('.bid-player-text').text(player).removeClass('d-none');

        // Result effects (skipped while replaying a saved game).
        if (!isRestoring) {
          const isRed = teamLeft.includes(player);
          if (currentScoringType === 'made' && bidVal === 'Small Pepper') {
            smallPepperConfetti(isRed);
          } else if (currentScoringType === 'made' && bidVal === 'Big Pepper') {
            bigPepperConfetti(isRed);
          } else if (currentScoringType === 'set') {
            triggerDamageFx(); // failed bid = "take damage"
          }
        }

        updateAllScores();
        saveState(); // Save state (row finalized)
      }

      function updateAllScores() {
        let redTotal = 0;
        let blackTotal = 0;
        let redTeamHadAgency = false;
        let blackTeamHadAgency = false;
        let gameIsOver = false;

        $('.game-row').each(function() {
            const row = $(this);
            const rowId = row.attr('id');
            
            const resType = row.find('.res-type').val();
            if (!resType) {
                $(`#${rowId}-history`).addClass('d-none');
                return;
            }

            const tricks = parseInt(row.find('.res-tricks').val());
            const bidVal = row.find('.bid-val').val();
            const suitVal = row.find('.bid-suit').val();
            const player = row.find('.bid-player').val();
            const isTeamLeft = teamLeft.includes(player);
            
            let leftPoints = 0;
            let rightPoints = 0;
            
            if (resType === 'made') {
              redTeamHadAgency = isTeamLeft;
              blackTeamHadAgency = !isTeamLeft;

              if (bidVal === "Small Pepper") {
                isTeamLeft ? leftPoints = 12 : rightPoints = 12;
              } else if (bidVal === "Big Pepper") {
                isTeamLeft ? leftPoints = 24 : rightPoints = 24;
              } else {
                const pointsForBidder = tricks;
                const pointsForOpponent = 8 - tricks;
                if(isTeamLeft) { leftPoints = pointsForBidder; rightPoints = pointsForOpponent; }
                else { rightPoints = pointsForBidder; leftPoints = pointsForOpponent; }
              }
            } else { // Scuppled
              redTeamHadAgency = !isTeamLeft;
              blackTeamHadAgency = isTeamLeft;

              let penalty = 0;
              if (bidVal === "Small Pepper") penalty = 12;
              else if (bidVal === "Big Pepper") penalty = 24;
              else penalty = parseInt(bidVal);
              
              if(isTeamLeft) leftPoints = -penalty; else rightPoints = -penalty;
              
              const pointsForOpponent = 8 - tricks;
              if(isTeamLeft) rightPoints = pointsForOpponent; else leftPoints = pointsForOpponent;
            }

            redTotal += leftPoints;
            blackTotal += rightPoints;

            $(`#${rowId}-hist-left`).text(redTotal);
            $(`#${rowId}-hist-right`).text(blackTotal);
            $(`#${rowId}-history`).removeClass('d-none');
        });

        $('#score-left').text(redTotal);
        $('#score-right').text(blackTotal);

        $('#score-left').removeClass('winner-circle');
        $('#score-right').removeClass('winner-circle');
        $('#finish-game-area').addClass('d-none');

        if ((redTotal >= 50 && redTeamHadAgency) || (blackTotal >= 50 && blackTeamHadAgency)) {
            gameIsOver = true;
            const isRedWinner = redTeamHadAgency; // when over, the agency team is the one >= 50
            if (isRedWinner) $('#score-left').addClass('winner-circle');
            else if (blackTeamHadAgency) $('#score-right').addClass('winner-circle');

            $('#finish-game-area').removeClass('d-none');

            // Celebrate only on the transition into a win, and never during a resume replay.
            if (!gameWasOver && !isRestoring) {
                celebrateWin(isRedWinner);
                showWinBanner(isRedWinner);
            }
            gameWasOver = true;
        } else {
             if (gameWasOver) hideWinBanner(); // an edit undid the win
             gameWasOver = false;
             addGameRow();
        }
      }

      // --- ANIMATIONS / JUICE ---
      // Confetti/celebration effects. All confetti is guarded so a missing CDN (offline)
      // simply skips it; the CSS shake/flash still work without any library.
      function teamConfettiColors(isRed) {
        return isRed
          ? ['#d63384', '#f78fb3', '#ffd700']  // Red team + gold
          : ['#212529', '#6c757d', '#ffd700']; // Black team + gold
      }

      function fireConfetti(opts) {
        if (typeof confetti === 'function') confetti(opts);
      }

      function smallPepperConfetti(isRed) {
        fireConfetti({ particleCount: 70, spread: 60, startVelocity: 35, origin: { y: 0.7 }, colors: teamConfettiColors(isRed) });
      }

      function bigPepperConfetti(isRed) {
        const colors = teamConfettiColors(isRed);
        fireConfetti({ particleCount: 150, spread: 110, startVelocity: 45, origin: { y: 0.65 }, colors });
        setTimeout(function() { fireConfetti({ particleCount: 80, angle: 60, spread: 70, origin: { x: 0, y: 0.8 }, colors }); }, 150);
        setTimeout(function() { fireConfetti({ particleCount: 80, angle: 120, spread: 70, origin: { x: 1, y: 0.8 }, colors }); }, 150);
      }

      function celebrateWin(isRed) {
        const colors = teamConfettiColors(isRed);
        fireConfetti({ particleCount: 180, spread: 130, startVelocity: 45, origin: { y: 0.45 }, colors });
        if (typeof confetti !== 'function') return;
        const end = Date.now() + 1500; // ~1.5s of streamers from both sides
        (function frame() {
          confetti({ particleCount: 6, angle: 60, spread: 65, origin: { x: 0 }, colors });
          confetti({ particleCount: 6, angle: 120, spread: 65, origin: { x: 1 }, colors });
          if (Date.now() < end) requestAnimationFrame(frame);
        })();
      }

      // Retrigger a CSS animation by removing the class, forcing reflow, re-adding it.
      function replayAnimation(el, className) {
        if (!el) return;
        el.classList.remove(className);
        void el.offsetWidth;
        el.classList.add(className);
      }

      function triggerDamageFx() {
        replayAnimation(document.getElementById('damage-flash'), 'active');
        replayAnimation(document.getElementById('sticky-header'), 'shake');
      }

      function showWinBanner(isRed) {
        const teamName = isRed
          ? (teamLeft.length ? teamLeft.join(' / ') : 'Red')
          : (teamRight.length ? teamRight.join(' / ') : 'Black');
        const text = $('#win-banner-text');
        text.text('🏆 ' + teamName + ' win!');
        text.css('color', isRed ? '#d63384' : '#212529');
        // Going from d-none (hidden) to shown restarts the CSS win-pop animation.
        $('#win-banner').removeClass('d-none');
        // Dismiss on the next click anywhere (a mistaken win, or going back to edit).
        // Deferred so the very click that ended the game doesn't instantly dismiss it.
        setTimeout(function() {
          document.addEventListener('click', hideWinBanner, { once: true });
        }, 0);
      }

      function hideWinBanner() {
        $('#win-banner').addClass('d-none');
      }

      function uploadGameData() {
        const gameHistory = [];
        $('.game-row').each(function() {
            const row = $(this);
            const resType = row.find('.res-type').val();
            if (!resType) return;

            const rowCount = row.attr('id').replace('row-','');
            const player = row.find('.bid-player').val();
            const bidVal = row.find('.bid-val').val();
            const suitVal = row.find('.bid-suit').val();
            const tricks = parseInt(row.find('.res-tricks').val());
            const redScore = parseInt(row.find(`#row-${rowCount}-hist-left`).text());
            const blackScore = parseInt(row.find(`#row-${rowCount}-hist-right`).text());

            gameHistory.push({
              round: parseInt(rowCount),
              bidder: player,
              bid: bidVal,
              suit: suitVal,
              result: resType, 
              tricks: tricks,
              runningScore: { red: redScore, black: blackScore }
            });
        });

        const btn = $('#btn-upload');
        btn.prop('disabled', true).text('Uploading...');
        
        const finalData = {
          date: $('#game-date').val(),
          teams: { red: teamLeft, black: teamRight },
          winner: $('#score-left').hasClass('winner-circle') ? 'Red' : 'Black',
          finalScore: { red: parseInt($('#score-left').text()), black: parseInt($('#score-right').text()) },
          history: gameHistory
        };
        
        google.script.run
          .withSuccessHandler(function(res) {
            // Branded in-page modal instead of a native alert(), which would stamp
            // the long GAS sandbox URL on the dialog and alarm users.
            $('#upload-result-text').text(res);
            new bootstrap.Modal('#uploadResultModal').show();
            btn.text('Uploaded!');
            // Clear save on success
            localStorage.removeItem(STORAGE_KEY);
          })
          .withFailureHandler(function(err) {
            $('#upload-result-text').text('Upload failed — please try again. (' + (err && err.message ? err.message : err) + ')');
            new bootstrap.Modal('#uploadResultModal').show();
            btn.prop('disabled', false).text('Upload Game Result');
          })
          .saveGameData(JSON.stringify(finalData));
      }