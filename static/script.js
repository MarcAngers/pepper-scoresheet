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

      // --- BACKGROUND PEPPERS ----------------------------------------------
      // Four pepper icons from assets/, traced to paths. Each one is TWO paths:
      // `fill` is the solid silhouette, painted in the page colour so the ruled
      // sheet behind it is covered rather than showing through the middle, and
      // `ink` is the line art laid over it. Leaving the middle transparent made
      // them far too loud.
      //
      // These are elements rather than a background image on purpose: the whole
      // point is that they GET DENSER as the sheet grows, and a tiled background
      // can only repeat. Band 0 gets one, and each band down the page gets a
      // little more until the cap — a four-round game shows a couple, a
      // twenty-round game is covered in them.
      const BG_PEPPERS = {
        bell: { w: 75.5, h: 100,
          fill: 'M58.8 0.0 L61.7 0.0 L63.1 0.5 L64.9 1.6 L67.1 3.8 L67.6 4.7 L67.6 7.7 L66.4 10.8 L64.0 13.3 L59.2 12.8 L57.9 12.2 L56.3 10.6 L54.5 11.0 L52.3 12.8 L50.0 16.0 L48.0 20.0 L47.5 21.8 L48.9 22.3 L51.1 20.9 L54.3 20.0 L57.9 20.0 L60.1 20.5 L63.1 21.6 L66.0 24.1 L68.5 25.0 L70.3 26.4 L72.3 28.6 L74.5 33.6 L75.5 39.4 L75.2 46.6 L73.9 55.6 L68.5 80.4 L66.7 84.9 L64.6 87.8 L60.8 91.2 L57.9 92.8 L54.5 93.9 L50.2 94.4 L47.3 97.7 L44.8 99.3 L42.3 100.0 L40.1 100.0 L35.4 100.0 L31.5 99.5 L28.6 98.4 L25.5 95.7 L22.7 95.5 L20.5 94.8 L16.0 92.1 L12.8 89.0 L10.6 85.8 L7.7 79.3 L1.4 55.6 L0.0 45.7 L0.0 41.7 L0.7 36.5 L1.6 33.1 L3.6 28.4 L4.7 26.6 L7.9 23.6 L9.0 23.0 L11.3 22.5 L16.2 19.8 L19.6 19.1 L22.3 19.1 L25.9 20.0 L28.4 21.4 L30.2 23.0 L34.7 20.9 L37.4 20.7 L39.4 16.4 L42.1 12.2 L48.2 5.6 L52.5 2.7 L58.8 0.0 Z',
          ink: 'M58.8 0.0 L61.7 0.0 L63.1 0.5 L64.9 1.6 L67.1 3.8 L67.6 4.7 L67.6 7.7 L66.4 10.8 L64.0 13.3 L59.2 12.8 L57.9 12.2 L56.3 10.6 L54.5 11.0 L52.3 12.8 L50.0 16.0 L48.0 20.0 L47.5 21.8 L48.9 22.3 L51.1 20.9 L54.3 20.0 L57.9 20.0 L60.1 20.5 L63.1 21.6 L66.0 24.1 L68.5 25.0 L70.3 26.4 L72.3 28.6 L74.5 33.6 L75.5 39.4 L75.2 46.6 L73.9 55.6 L68.5 80.4 L66.7 84.9 L64.6 87.8 L60.8 91.2 L57.9 92.8 L54.5 93.9 L50.2 94.4 L47.3 97.7 L44.8 99.3 L42.3 100.0 L40.1 100.0 L35.4 100.0 L31.5 99.5 L28.6 98.4 L25.5 95.7 L22.7 95.5 L20.5 94.8 L16.0 92.1 L12.8 89.0 L10.6 85.8 L7.7 79.3 L1.4 55.6 L0.0 45.7 L0.0 41.7 L0.7 36.5 L1.6 33.1 L3.6 28.4 L4.7 26.6 L7.9 23.6 L9.0 23.0 L11.3 22.5 L16.2 19.8 L19.6 19.1 L22.3 19.1 L25.9 20.0 L28.4 21.4 L30.2 23.0 L34.7 20.9 L37.4 20.7 L39.4 16.4 L42.1 12.2 L48.2 5.6 L52.5 2.7 L58.8 0.0 Z M12.8 26.4 L13.3 26.4 L14.2 27.3 L14.2 27.7 L13.3 28.6 L10.8 29.7 L8.6 32.2 L6.8 36.7 L6.3 39.0 L6.3 42.8 L5.2 43.7 L4.1 43.0 L4.1 38.7 L5.4 33.6 L6.8 31.1 L9.5 28.2 L12.8 26.4 Z M60.6 27.0 L61.5 27.0 L64.0 28.4 L66.0 30.2 L67.8 32.7 L69.4 37.2 L69.4 39.2 L68.9 39.6 L68.0 39.9 L67.3 39.2 L66.2 34.5 L64.6 31.8 L63.5 30.6 L60.8 29.3 L59.7 28.2 L60.6 27.0 Z M24.1 34.7 L25.2 35.6 L25.2 36.3 L22.5 38.1 L21.2 39.9 L20.0 42.6 L19.6 45.0 L19.6 48.6 L20.5 55.2 L22.7 65.3 L22.7 66.4 L21.8 67.3 L21.4 67.3 L20.5 66.4 L18.9 59.2 L17.3 49.3 L17.3 44.6 L18.5 40.3 L19.8 38.1 L22.1 35.8 L24.1 34.7 Z M64.9 70.7 L65.5 70.7 L66.2 71.4 L66.2 73.2 L64.4 80.2 L61.7 84.7 L59.0 87.4 L57.2 88.5 L56.8 88.7 L55.6 87.6 L56.8 86.3 L59.5 84.2 L61.5 81.3 L63.1 77.3 L64.0 71.6 L64.9 70.7 Z M49.1 74.8 L49.5 74.8 L50.7 75.9 L49.3 84.0 L48.2 87.8 L46.2 91.4 L43.9 93.7 L41.2 95.3 L39.4 95.7 L39.0 95.7 L38.1 94.8 L38.1 94.4 L39.0 93.5 L42.3 92.3 L43.9 91.0 L45.5 88.5 L47.3 82.7 L48.2 75.9 L49.1 74.8 Z M59.0 2.5 L62.2 2.7 L64.9 4.5 L65.1 7.4 L64.0 10.4 L63.5 10.8 L59.5 10.4 L56.8 7.9 L54.7 8.3 L52.5 9.7 L48.9 13.5 L45.7 19.1 L43.7 25.0 L43.0 29.1 L38.5 29.7 L32.4 31.8 L30.9 31.8 L28.8 30.9 L29.5 30.2 L33.3 30.4 L34.7 29.7 L37.2 27.3 L42.1 16.4 L46.6 10.1 L49.8 7.2 L52.5 5.4 L59.0 2.5 Z M20.3 21.6 L25.0 22.3 L27.9 23.9 L30.0 25.9 L30.9 27.7 L28.2 27.5 L27.3 28.4 L27.0 29.3 L25.9 30.0 L21.2 25.2 L18.0 23.4 L15.8 22.7 L17.3 22.1 L20.3 21.6 Z M54.7 22.5 L57.7 22.5 L60.6 23.2 L54.3 24.5 L50.7 26.6 L49.1 27.9 L46.6 28.2 L45.9 27.7 L46.6 24.5 L47.3 24.3 L48.6 25.0 L51.6 23.4 L54.7 22.5 Z M36.0 23.2 L36.0 23.9 L34.5 26.8 L33.6 27.3 L33.1 26.4 L32.0 24.8 L33.6 23.9 L36.0 23.2 Z M11.9 24.8 L14.4 25.0 L17.1 25.9 L20.5 27.7 L23.2 30.4 L20.3 30.9 L17.6 32.4 L14.4 36.0 L12.8 39.9 L12.4 42.6 L12.4 47.7 L14.2 59.0 L15.5 60.8 L16.0 60.8 L17.1 59.7 L17.1 59.0 L15.1 47.1 L15.3 41.4 L17.1 36.5 L19.6 34.0 L22.1 33.1 L26.6 33.1 L31.8 34.7 L36.7 32.9 L42.1 31.8 L46.2 31.8 L50.0 32.7 L52.0 33.8 L54.1 36.7 L55.2 42.1 L55.0 51.1 L56.1 52.3 L56.5 52.3 L57.7 51.1 L57.9 49.8 L57.9 41.4 L57.0 37.2 L54.7 33.1 L52.5 31.1 L50.2 30.0 L54.7 27.3 L57.7 26.4 L61.0 25.9 L64.4 26.1 L66.7 26.8 L68.7 27.9 L69.8 29.1 L71.6 32.4 L72.5 35.8 L73.0 40.5 L72.7 45.9 L71.6 54.1 L69.1 66.2 L66.2 79.3 L64.9 82.9 L63.5 85.6 L61.0 88.3 L57.0 90.5 L51.6 91.9 L52.5 89.6 L53.2 86.3 L56.5 64.2 L55.0 62.6 L53.6 64.2 L50.9 83.1 L49.5 90.1 L48.0 93.7 L45.7 96.2 L42.1 97.5 L33.1 97.3 L30.4 96.6 L28.6 95.7 L27.0 94.4 L25.5 92.1 L23.6 88.3 L22.3 83.8 L19.4 69.8 L18.2 68.5 L17.6 68.5 L16.4 69.8 L20.3 86.5 L23.0 92.8 L21.4 92.6 L19.4 91.7 L15.5 88.7 L11.9 83.3 L9.9 78.2 L3.8 55.2 L2.5 44.6 L2.9 38.1 L5.0 31.1 L7.7 26.6 L9.9 25.2 L11.9 24.8 Z' },
        fresno: { w: 95.2, h: 100,
          fill: 'M83.8 0.0 L92.7 1.0 L94.3 2.5 L95.2 7.6 L91.1 11.4 L89.8 11.1 L87.3 8.6 L84.1 8.6 L79.7 12.4 L77.5 17.1 L77.1 19.7 L78.4 23.5 L83.5 29.5 L87.0 38.4 L84.1 48.6 L71.7 68.9 L50.2 90.2 L32.1 98.4 L22.2 99.0 L7.6 100.0 L4.1 99.7 L0.0 95.6 L0.0 94.0 L3.2 87.0 L21.9 70.5 L38.1 45.1 L46.3 22.2 L48.6 20.3 L55.6 17.8 L63.8 17.8 L66.7 15.6 L74.6 5.4 L83.8 0.0 Z',
          ink: 'M83.8 0.0 L92.7 1.0 L94.3 2.5 L95.2 7.6 L91.1 11.4 L89.8 11.1 L87.3 8.6 L84.1 8.6 L79.7 12.4 L77.5 17.1 L77.1 19.7 L78.4 23.5 L83.5 29.5 L87.0 38.4 L84.1 48.6 L71.7 68.9 L50.2 90.2 L32.1 98.4 L22.2 99.0 L7.6 100.0 L4.1 99.7 L0.0 95.6 L0.0 94.0 L3.2 87.0 L21.9 70.5 L38.1 45.1 L46.3 22.2 L48.6 20.3 L55.6 17.8 L63.8 17.8 L66.7 15.6 L74.6 5.4 L83.8 0.0 Z M54.3 24.8 L55.2 24.8 L56.2 25.7 L56.2 26.7 L53.0 29.2 L51.4 31.7 L47.3 46.3 L42.9 54.9 L41.9 55.6 L40.3 54.0 L44.4 45.7 L48.6 31.1 L49.8 28.9 L54.3 24.8 Z M76.5 29.2 L78.4 30.8 L80.0 35.2 L79.7 40.0 L78.1 41.9 L77.5 41.9 L76.2 40.6 L77.1 36.5 L75.2 30.5 L76.5 29.2 Z M73.7 46.0 L74.3 46.0 L75.6 47.3 L75.2 48.3 L67.0 63.8 L42.2 87.9 L36.5 91.4 L30.5 93.0 L29.5 93.0 L28.6 92.1 L28.6 91.4 L29.8 90.2 L34.3 89.2 L40.3 86.0 L63.8 63.5 L65.4 61.3 L71.4 48.9 L73.7 46.0 Z M83.5 3.5 L91.1 4.1 L91.7 7.3 L90.8 7.9 L87.9 5.4 L82.9 5.7 L76.8 11.1 L73.7 18.1 L74.3 20.6 L75.6 24.8 L72.4 24.8 L67.3 21.0 L64.8 20.6 L69.8 16.2 L76.2 7.9 L83.5 3.5 Z M55.2 21.3 L57.5 21.6 L59.4 23.8 L66.7 24.4 L72.4 28.6 L76.2 28.3 L80.6 30.8 L83.5 37.8 L80.6 48.6 L68.3 68.6 L49.5 87.0 L32.4 94.9 L27.9 95.2 L4.8 96.5 L3.5 95.2 L3.5 94.0 L6.0 88.3 L25.4 70.8 L41.3 45.7 L49.2 23.8 L55.2 21.3 Z' },
        habanero: { w: 77, h: 100,
          fill: 'M15.8 0.0 L17.9 0.0 L18.8 0.6 L21.2 2.7 L21.8 4.5 L21.8 6.7 L20.6 7.9 L17.0 9.4 L14.8 15.5 L15.2 17.6 L19.7 27.0 L20.3 27.6 L23.0 27.3 L24.2 27.0 L26.1 25.5 L31.8 24.5 L38.8 20.0 L50.0 21.5 L52.1 23.6 L59.1 33.6 L65.8 51.5 L74.5 60.0 L75.2 62.1 L77.0 82.7 L74.2 87.0 L72.1 89.1 L66.1 90.6 L64.2 94.8 L62.4 96.7 L54.8 100.0 L31.2 94.8 L27.9 91.8 L19.7 81.5 L11.8 75.5 L7.3 71.2 L0.3 60.6 L0.0 56.7 L0.6 49.4 L1.2 48.2 L7.0 42.7 L9.1 38.5 L11.8 36.4 L13.0 33.0 L8.5 23.6 L7.6 11.8 L13.6 1.5 L15.8 0.0 Z',
          ink: 'M15.8 0.0 L17.9 0.0 L18.8 0.6 L21.2 2.7 L21.8 4.5 L21.8 6.7 L20.6 7.9 L17.0 9.4 L14.8 15.5 L15.2 17.6 L19.7 27.0 L20.3 27.6 L23.0 27.3 L24.2 27.0 L26.1 25.5 L31.8 24.5 L38.8 20.0 L50.0 21.5 L52.1 23.6 L59.1 33.6 L65.8 51.5 L74.5 60.0 L75.2 62.1 L77.0 82.7 L74.2 87.0 L72.1 89.1 L66.1 90.6 L64.2 94.8 L62.4 96.7 L54.8 100.0 L31.2 94.8 L27.9 91.8 L19.7 81.5 L11.8 75.5 L7.3 71.2 L0.3 60.6 L0.0 56.7 L0.6 49.4 L1.2 48.2 L7.0 42.7 L9.1 38.5 L11.8 36.4 L13.0 33.0 L8.5 23.6 L7.6 11.8 L13.6 1.5 L15.8 0.0 Z M45.8 33.0 L47.6 34.8 L49.4 38.5 L52.1 47.9 L54.5 53.9 L67.0 63.3 L70.3 66.7 L70.9 68.5 L70.0 83.6 L68.2 85.8 L62.7 85.5 L60.3 83.9 L59.7 81.5 L59.4 72.7 L52.7 72.4 L47.9 71.5 L46.1 71.8 L47.0 81.8 L55.2 87.0 L57.3 89.1 L56.4 90.0 L55.2 89.7 L47.9 85.5 L44.5 82.7 L43.9 74.5 L43.0 70.0 L44.5 68.5 L45.8 68.5 L51.5 69.7 L59.4 70.0 L60.9 70.6 L61.8 71.5 L62.4 73.3 L62.4 82.4 L64.2 83.0 L67.0 83.0 L67.6 82.1 L67.9 78.5 L68.2 67.9 L64.8 64.5 L54.5 57.3 L52.1 54.8 L46.7 38.5 L44.5 34.5 L45.8 33.0 Z M28.8 33.3 L30.3 33.3 L33.9 34.5 L37.6 36.4 L40.3 39.1 L47.0 53.3 L46.1 54.8 L45.5 54.8 L44.2 53.6 L40.6 44.8 L37.9 39.7 L33.3 37.0 L29.1 36.1 L27.9 34.8 L28.8 33.3 Z M15.8 39.4 L17.3 40.6 L16.4 43.6 L16.4 45.5 L20.0 55.5 L33.9 68.2 L37.9 75.8 L37.9 76.4 L36.7 77.3 L35.2 76.1 L31.2 68.2 L17.6 56.1 L13.6 45.2 L14.5 40.6 L15.8 39.4 Z M20.0 69.7 L22.7 70.9 L27.6 75.2 L32.7 82.4 L38.8 88.8 L41.8 90.0 L49.7 91.2 L50.9 92.4 L50.0 93.3 L47.9 93.6 L42.1 92.7 L38.2 91.2 L30.0 82.7 L25.8 76.7 L23.3 74.2 L19.1 71.2 L20.0 69.7 Z M16.4 3.0 L17.9 3.3 L18.8 5.5 L16.1 6.4 L14.5 7.9 L11.8 14.8 L11.8 17.3 L17.3 28.8 L19.4 30.6 L21.5 30.3 L19.4 33.6 L15.5 35.2 L16.1 32.1 L11.2 21.8 L10.6 12.1 L15.8 3.3 L16.4 3.0 Z M39.1 23.0 L49.4 24.5 L56.4 34.8 L62.4 51.5 L71.5 60.6 L72.1 62.7 L73.6 83.0 L71.2 86.1 L64.2 88.2 L63.0 89.4 L61.2 93.9 L56.1 96.4 L53.3 96.7 L31.5 91.8 L23.0 81.2 L10.0 70.3 L3.6 60.6 L3.0 59.4 L3.6 49.7 L6.4 47.0 L5.2 57.3 L6.4 59.4 L12.7 65.8 L13.9 64.2 L8.5 57.3 L10.0 43.0 L11.5 40.0 L12.1 39.4 L20.3 37.0 L26.7 28.5 L32.7 27.9 L41.5 29.4 L43.0 27.9 L41.5 26.1 L36.1 25.5 L39.1 23.0 Z' },
        poblano: { w: 75.3, h: 100,
          fill: 'M18.7 0.0 L21.0 0.3 L24.7 3.4 L22.7 7.5 L23.3 12.1 L24.4 13.8 L28.7 11.5 L33.6 11.2 L37.9 8.9 L45.1 9.8 L49.1 13.5 L56.0 21.6 L60.6 33.9 L64.7 51.4 L75.0 75.9 L75.3 87.4 L71.0 92.5 L71.0 96.8 L69.5 98.0 L67.5 99.4 L61.5 100.0 L48.6 95.1 L16.1 66.7 L3.2 45.1 L0.0 35.1 L0.3 33.0 L3.2 27.3 L4.6 25.9 L8.9 23.9 L12.6 19.5 L16.4 17.8 L14.1 10.6 L14.4 4.3 L14.7 2.3 L15.8 1.1 L18.7 0.0 Z',
          ink: 'M18.7 0.0 L21.0 0.3 L24.7 3.4 L22.7 7.5 L23.3 12.1 L24.4 13.8 L28.7 11.5 L33.6 11.2 L37.9 8.9 L45.1 9.8 L49.1 13.5 L56.0 21.6 L60.6 33.9 L64.7 51.4 L75.0 75.9 L75.3 87.4 L71.0 92.5 L71.0 96.8 L69.5 98.0 L67.5 99.4 L61.5 100.0 L48.6 95.1 L16.1 66.7 L3.2 45.1 L0.0 35.1 L0.3 33.0 L3.2 27.3 L4.6 25.9 L8.9 23.9 L12.6 19.5 L16.4 17.8 L14.1 10.6 L14.4 4.3 L14.7 2.3 L15.8 1.1 L18.7 0.0 Z M35.3 15.8 L40.2 16.1 L45.7 18.7 L48.0 20.7 L52.6 26.4 L51.7 27.9 L51.1 27.9 L44.8 21.0 L40.2 18.7 L35.3 18.4 L34.2 17.2 L35.3 15.8 Z M21.3 26.7 L21.8 26.7 L23.0 27.9 L15.5 35.6 L15.2 38.2 L22.4 51.7 L23.3 54.6 L23.3 57.5 L22.4 58.3 L21.8 58.3 L20.7 57.2 L20.7 54.9 L19.8 52.0 L12.6 38.2 L12.6 35.9 L13.5 34.5 L21.3 26.7 Z M44.3 39.9 L44.8 39.9 L46.3 41.7 L53.2 58.9 L65.8 77.0 L68.7 81.9 L68.7 85.3 L68.1 87.1 L67.2 87.9 L67.0 88.2 L65.5 86.8 L66.4 83.6 L65.5 81.0 L50.3 58.6 L43.4 41.7 L43.4 40.8 L44.3 39.9 Z M37.9 67.2 L42.2 71.6 L52.0 83.9 L54.6 86.5 L58.3 88.5 L59.5 89.7 L58.3 91.1 L54.6 89.4 L49.7 84.8 L41.7 74.4 L36.8 69.0 L36.8 68.4 L37.9 67.2 Z M17.2 5.5 L19.0 6.3 L20.4 6.3 L19.5 8.0 L20.4 12.4 L22.1 15.5 L24.7 18.1 L26.7 19.0 L25.0 20.7 L23.0 21.6 L19.3 22.4 L19.8 19.8 L17.0 10.6 L17.2 5.5 Z M38.2 11.8 L44.8 12.6 L53.2 21.8 L58.0 35.1 L62.4 53.2 L72.1 76.1 L72.4 86.8 L68.1 92.2 L67.8 96.3 L66.1 96.8 L61.8 97.1 L49.7 92.5 L46.6 89.9 L18.7 65.8 L6.0 44.8 L2.9 34.8 L3.4 32.8 L6.0 28.2 L9.8 26.4 L11.2 25.0 L11.2 25.6 L12.4 26.7 L14.1 26.7 L25.0 24.1 L33.3 15.8 L31.9 14.4 L31.3 14.4 L29.6 16.1 L26.7 15.8 L27.3 15.2 L29.6 14.1 L33.9 14.1 L38.2 11.8 Z M16.4 20.7 L16.7 21.0 L16.1 22.7 L13.5 23.6 L12.6 23.6 L13.5 22.1 L16.4 20.7 Z' }
      };
      const BG_BAND = 520;      // px of page per band
      const BG_MAX_PER_BAND = 20;
      const BG_SEED = 20261203;
      const BG_GAP = 10;        // clear space every pepper keeps around itself
      const BG_TRIES = 36;      // placements tried before a pepper is given up on

      // A hash, not a sequence: a pepper's position depends only on its own
      // index, so bands already on screen keep their peppers exactly where they
      // were when a new round pushes the page longer.
      function bgRand(n) {
        let t = (n * 1103515245 + 12345) >>> 0;
        t ^= t >>> 15; t = Math.imul(t, 2246822507) >>> 0;
        t ^= t >>> 13; t = Math.imul(t, 3266489909) >>> 0;
        return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
      }

      function layoutBackgroundPeppers() {
        const host = document.getElementById('bg-peppers');
        if (!host) return;
        host.style.height = '0px';           // measure the page without it
        const W = document.documentElement.clientWidth;
        const H = Math.max(document.body.scrollHeight, window.innerHeight);
        host.style.height = H + 'px';

        const keys = Object.keys(BG_PEPPERS);
        const placed = [];   // boxes already down, so nothing lands on anything
        let html = '';
        for (let b = 0; b * BG_BAND < H; b++) {
          // 2, 3, 5, 7, 9, 11, 14 ... the ramp is the whole point: the first
          // screen of a fresh game is dotted, and by twenty rounds the sheet is
          // thick with them. These are what is ASKED for — the gap rule below
          // has the final say, and on a narrow screen the deep bands cannot
          // take anything like this many.
          const n = Math.min(BG_MAX_PER_BAND,
            Math.max(2, 2 + Math.round((b - 0.5) * 2.1)));
          // Deep bands also run SMALLER. Size is what caps a band once the gap
          // rule bites, so holding 115-210px all the way down would flatten the
          // ramp exactly where it is supposed to be climbing. They stay far
          // larger than the dashboard's 20-30px, and the mix reads as scatter.
          const scale = Math.max(0.6, 1 - b * 0.055);
          for (let i = 0; i < n; i++) {
            const k = b * 97 + i * 13;
            // Each attempt draws its own numbers, so a pepper with nowhere to go
            // moves instead of shrinking or shoving the ones already down — and
            // if none of its tries fit it is simply dropped, which is what keeps
            // the field from fighting itself once a band is full. Bands are laid
            // in order, so peppers already on screen stay put when a new round
            // lengthens the page.
            for (let a = 0; a < BG_TRIES; a++) {
              const r = function (j) { return bgRand(BG_SEED + k * 9 + a * 1013 + j); };
              const shape = BG_PEPPERS[keys[Math.floor(r(1) * keys.length)]];
              const size = (115 + r(2) * 95) * scale;
              // Pushed toward whichever edge, because the middle is where the
              // rows sit and a pepper under them is wasted. The pull eases off
              // further down the page: by then the band is asking for more
              // peppers than two gutters can hold, and a hard bias would just
              // make them fail to place rather than fill the sheet.
              const bias = Math.min(0.8, 0.35 + b * 0.07);  // 1 = even, lower = edges
              const edge = Math.pow(r(3), bias) * (r(4) < 0.5 ? -1 : 1);
              const w = size * shape.w / 100, hh = size * shape.h / 100;
              const x = (0.5 + edge * 0.48) * W - w / 2;
              const y = b * BG_BAND + r(5) * (BG_BAND - 40);
              const deg = r(6) * 70 - 35;

              // What a neighbour has to clear is the ROTATED box. The pepper is a
              // diagonal shape sitting well inside its own box, so this plus a
              // small gap reads as real air between them rather than a near miss.
              const rad = Math.abs(deg) * Math.PI / 180;
              const bw = w * Math.cos(rad) + hh * Math.sin(rad);
              const bh = w * Math.sin(rad) + hh * Math.cos(rad);
              const box = { x: x + (w - bw) / 2, y: y + (hh - bh) / 2, w: bw, h: bh };

              let clear = true;
              for (let p = 0; p < placed.length && clear; p++) {
                const q = placed[p];
                clear = box.x + box.w + BG_GAP <= q.x || q.x + q.w + BG_GAP <= box.x
                     || box.y + box.h + BG_GAP <= q.y || q.y + q.h + BG_GAP <= box.y;
              }
              if (!clear) continue;

              placed.push(box);
              html += '<svg class="bg-pep" viewBox="0 0 ' + shape.w + ' ' + shape.h + '"'
                + ' width="' + w.toFixed(1) + '" height="' + hh.toFixed(1) + '"'
                + ' style="left:' + x.toFixed(1) + 'px;top:' + y.toFixed(1) + 'px;'
                + 'transform:rotate(' + deg.toFixed(1) + 'deg)">'
                + '<path d="' + shape.fill + '" fill="var(--page)"/>'
                + '<path fill-rule="evenodd" d="' + shape.ink + '" fill="var(--bg-ink)"/>'
                + '</svg>';
              break;
            }
          }
        }
        host.innerHTML = html;
      }

      let bgPepperTimer = null;
      function scheduleBackgroundPeppers() {
        clearTimeout(bgPepperTimer);
        bgPepperTimer = setTimeout(layoutBackgroundPeppers, 120);
      }

      // --- THEME ---------------------------------------------------------------
      // applyTheme() runs as this file is parsed, in <head>, so the page paints in
      // the right theme rather than flashing white first. data-bs-theme goes on
      // alongside our own attribute, which brings Bootstrap's components with us.
      //
      // The choice rides along to the stats page in the query string the same way
      // `me` does, because the two pages may not share a localStorage origin.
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

      function currentTheme() {
        return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      }

      function setTheme(theme) {
        const t = applyTheme(theme);
        try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* private mode */ }
        updateStatsLink(); // the link carries the theme across to the other page
      }

      (function () {
        let stored = null;
        try { stored = localStorage.getItem(THEME_KEY); } catch (e) { /* private mode */ }
        const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        applyTheme(stored || (dark ? 'dark' : 'light'));
      })();

      // The google.script.run bridge only exists when served by Google Apps Script.
      // Guard every call so the UI still works (alphabetical, no identity sync) in
      // local preview or before the backend is deployed.
      function gasAvailable() {
        return typeof google !== 'undefined' && google.script && google.script.run;
      }

      // DOMContentLoaded, NOT $(document).ready: this file is parsed in <head>,
      // where jQuery does not exist yet — it loads at the end of <body>. A
      // top-level $() here throws before the rest of the file is reached, taking
      // every statement below with it, and the page still looks fine because
      // function declarations have already been hoisted. DOMContentLoaded fires
      // after those bottom scripts have run, so $ is there inside the callback.
      document.addEventListener('DOMContentLoaded', function() {
        $('#theme-toggle').on('click', function() {
          setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
        });
        applyTheme(currentTheme()); // the button exists now, so sync aria-checked
        $(window).on('resize', scheduleBackgroundPeppers);
        scheduleBackgroundPeppers();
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
      // string because that page may not share this one localStorage origin, and so
      // does the theme.
      function updateStatsLink() {
        if (!gasAvailable()) {
          $('#link-stats').attr('href', '/dev/stats?theme=' + currentTheme()
            + (currentUser ? '&me=' + encodeURIComponent(currentUser) : ''));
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
        $('#link-stats').attr('href', webAppUrl + sep + 'page=stats&theme=' + currentTheme() + me);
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
        scheduleBackgroundPeppers(); // the sheet just changed length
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