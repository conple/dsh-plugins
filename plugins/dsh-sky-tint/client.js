/**
 * Client half of dsh-sky-tint.
 *
 * The plugin stacks one token layer on top of the active DSH theme through the
 * Client `theme` service (`overrideTokens`). Every minute it recomputes the
 * layer from the local time of day and the latest Open-Meteo reading, so the
 * workspace background, raised surfaces, sidebar and hairlines drift with the
 * sky while text, brand and state tokens stay with the theme the user picked.
 *
 * Two deliberate choices:
 * - The only control is one native `<select>` in the composer dock. A DOM
 *   popover would open toward the window bottom and be clipped, so the options
 *   ride the OS menu instead.
 * - Feedback-loop pitfall (`painting`): writing a token layer emits
 *   `theme/change`, and this plugin listens to that event to re-tint when the
 *   user switches light/dark. Without the guard the listener would re-enter the
 *   write on its own emission and spin forever.
 */
window.__ModuleLoader__.load({
  id: 'dsh-sky-tint',
  factory(require) {
    var React = require('react');
    var h = React.createElement;

    /* @sky-tint-engine:start */
    // ---------------------------------------------------------------- engine
    // Pure functions only: no DOM, no services, no timers. The smoke test in
    // tools/test-sky-tint.mjs extracts exactly this block and exercises it.

    /**
     * Time stops: minute of day -> hue (deg), saturation, lightness delta.
     *
     * The hue path is deliberately picked so no segment crosses green: the day
     * arcs indigo -> rose/violet -> sky blue, and dusk arcs blue -> violet ->
     * rose -> amber. Adjacent stops stay within ~50 degrees, and the 08:00-09:00
     * hand-off drops saturation so that short sweep reads as pale, not pink.
     */
    var STOPS = [
      { m: 0, h: 232, s: 0.36, dl: -0.2 },
      { m: 180, h: 240, s: 0.38, dl: -0.1 },
      { m: 270, h: 258, s: 0.42, dl: 0.0 },
      { m: 315, h: 290, s: 0.5, dl: 0.3 },
      { m: 360, h: 325, s: 0.58, dl: 0.5 },
      { m: 405, h: 350, s: 0.62, dl: 0.6 },
      { m: 450, h: 12, s: 0.62, dl: 0.7 },
      { m: 480, h: 12, s: 0.56, dl: 0.7 },
      { m: 495, h: 345, s: 0.4, dl: 0.65 },
      { m: 510, h: 300, s: 0.32, dl: 0.6 },
      { m: 525, h: 255, s: 0.34, dl: 0.55 },
      { m: 540, h: 228, s: 0.4, dl: 0.5 },
      { m: 570, h: 212, s: 0.46, dl: 0.7 },
      { m: 600, h: 206, s: 0.5, dl: 0.85 },
      { m: 630, h: 204, s: 0.52, dl: 0.9 },
      { m: 720, h: 204, s: 0.52, dl: 1.0 },
      { m: 870, h: 196, s: 0.48, dl: 0.8 },
      { m: 960, h: 205, s: 0.46, dl: 0.6 },
      { m: 1005, h: 235, s: 0.5, dl: 0.4 },
      { m: 1050, h: 280, s: 0.55, dl: 0.2 },
      { m: 1095, h: 320, s: 0.6, dl: 0.0 },
      { m: 1125, h: 350, s: 0.62, dl: -0.1 },
      { m: 1155, h: 20, s: 0.64, dl: -0.2 },
      { m: 1200, h: 330, s: 0.55, dl: -0.2 },
      { m: 1260, h: 280, s: 0.48, dl: -0.2 },
      { m: 1320, h: 248, s: 0.4, dl: -0.2 },
      { m: 1440, h: 232, s: 0.36, dl: -0.2 }
    ];

    /**
     * Surfaces this plugin tints. Each entry carries the light and dark
     * baseline lightness plus the fraction of the sampled saturation applied
     * in that mode. Text, brand and state tokens are deliberately absent.
     */
    var SURFACES = {
      '--dsw-alias-bg-base': { light: [95.6, 0.45], dark: [9.6, 0.42] },
      '--dsw-alias-bg-layer-1': { light: [97.6, 0.38], dark: [12.4, 0.36] },
      '--dsw-alias-bg-layer-2': { light: [98.8, 0.40], dark: [15.0, 0.34] },
      '--dsw-alias-bg-overlay': { light: [99.3, 0.34], dark: [17.2, 0.30] },
      '--dsw-specific-sidebar-fill': { light: [92.4, 0.50], dark: [7.2, 0.45] },
      '--dsw-alias-border-l1': { light: [87.5, 0.32], dark: [22.0, 0.30] }
    };

    /** Cities the chip can follow. Coordinates feed the Open-Meteo query. */
    var CITIES = [
      { id: 'shenzhen', lat: 22.54, lon: 114.06 },
      { id: 'qingdao', lat: 36.07, lon: 120.38 },
      { id: 'changsha', lat: 28.23, lon: 112.94 },
      { id: 'chengdu', lat: 30.57, lon: 104.07 },
      { id: 'chongqing', lat: 29.56, lon: 106.55 },
      { id: 'xian', lat: 34.34, lon: 108.94 },
      { id: 'wuhan', lat: 30.59, lon: 114.31 },
      { id: 'hangzhou', lat: 30.27, lon: 120.16 },
      { id: 'nanjing', lat: 32.06, lon: 118.8 },
      { id: 'shanghai', lat: 31.23, lon: 121.47 },
      { id: 'beijing', lat: 39.9, lon: 116.4 },
      { id: 'harbin', lat: 45.8, lon: 126.53 },
      { id: 'guangzhou', lat: 23.13, lon: 113.26 },
      { id: 'lhasa', lat: 29.65, lon: 91.14 },
      { id: 'mars', lat: 18.44, lon: 77.45, kind: 'mars' }
    ];

    /**
     * One tiny skyline per city: six block heights (0-9) on a 24x12 canvas
     * plus one landmark. Drawn as a flat silhouette filled with the current sky
     * hue, so the chip reads as "this city, under this sky".
     */
    var CITY_SKYLINE = {
      shenzhen: { bars: [3, 5, 4, 8, 5, 4], mark: 'spire', at: 3 },
      qingdao: { bars: [2.5, 3.5, 4.5, 6, 4, 2.5], mark: 'roof', at: 3 },
      changsha: { bars: [3, 4.5, 5.5, 4, 5, 3], mark: 'roof', at: 2 },
      chengdu: { bars: [4, 5, 3.5, 8, 5.5, 4], mark: 'spire', at: 3 },
      chongqing: { bars: [2.5, 5, 4, 6.5, 7.5, 4], mark: 'spire', at: 4 },
      xian: { bars: [3, 4, 5, 7, 4, 3], mark: 'roof', at: 3 },
      wuhan: { bars: [3.5, 5, 7, 4.5, 5, 3.5], mark: 'roof', at: 2 },
      hangzhou: { bars: [3, 4.5, 3.5, 6.5, 4, 3], mark: 'roof', at: 3 },
      nanjing: { bars: [4, 5, 3.5, 6, 4.5, 4], mark: 'dome', at: 3 },
      shanghai: { bars: [3, 5, 4, 9, 5, 4], mark: 'spire', at: 3 },
      beijing: { bars: [4, 6, 4, 7, 4.5, 4], mark: 'spire', at: 3 },
      harbin: { bars: [3.5, 4.5, 3.5, 6, 4, 3.5], mark: 'dome', at: 3 },
      guangzhou: { bars: [3, 4.5, 8, 4, 5, 3], mark: 'spire', at: 2 },
      lhasa: { bars: [3, 5, 4, 6, 4.5, 3], mark: 'peak', at: 3 },
      mars: { bars: [1, 1, 1, 1, 1, 1], mark: 'mars', at: 2 }
    };

    /**
     * Bespoke landmarks for the Earth cities, drawn in the chip's 24 x 10.5
     * mark box (px). Shape tuples:
     *   ['r', x, y, w, h, radius?]            rectangle
     *   ['c', x, y, d]                        circle
     *   ['p', x, y, w, h, 'clip-path points'] polygon
     * Each city's plain six-bar skyline stays behind as a dimmed backdrop.
     */
    var LANDMARK_SHAPES = {
      shenzhen: [
        ['r', 11.9, 0.2, 0.2, 1.0],
        ['p', 10.4, 1.0, 3.2, 9.5, '50% 0, 100% 100%, 0 100%'],
        ['r', 10.2, 8.8, 3.6, 1.7, 0.3]
      ],
      shanghai: [
        ['r', 11.8, 0.3, 0.4, 1.5],
        ['c', 10.9, 1.5, 2.2],
        ['r', 11.55, 3.6, 0.9, 2.9],
        ['c', 10.3, 4.9, 3.4],
        ['r', 11.55, 8.2, 0.9, 2.4]
      ],
      guangzhou: [
        ['r', 11.85, 0.2, 0.3, 1.0],
        ['p', 10.6, 1.1, 2.8, 9.4, '30% 0, 70% 0, 58% 50%, 68% 100%, 32% 100%, 42% 50%']
      ],
      beijing: [
        ['r', 11.85, 3.7, 0.3, 1.7],
        ['r', 12.15, 3.7, 1.3, 0.7],
        ['r', 7.9, 5.3, 8.2, 0.5, 0.2],
        ['r', 8.3, 5.8, 7.4, 1.3, 0.2],
        ['r', 6.7, 7.1, 10.6, 0.6, 0.2],
        ['r', 6.2, 7.7, 11.6, 2.8]
      ],
      xian: [
        ['r', 11.85, 1.2, 0.3, 1.1],
        ['r', 11.6, 2.3, 0.8, 1.0],
        ['r', 11.0, 3.3, 2.0, 1.2],
        ['r', 10.5, 4.5, 3.0, 1.3],
        ['r', 10.0, 5.8, 4.0, 1.4],
        ['r', 9.4, 7.2, 5.2, 1.5],
        ['r', 8.9, 8.7, 6.2, 1.8]
      ],
      hangzhou: [
        ['r', 11.85, 0.6, 0.3, 1.0],
        ['r', 11.6, 1.6, 0.8, 0.9],
        ['r', 11.1, 2.5, 1.8, 1.1],
        ['r', 10.75, 3.6, 2.5, 1.2],
        ['r', 10.45, 4.8, 3.1, 1.2],
        ['r', 10.1, 6.0, 3.8, 1.3],
        ['r', 9.7, 7.3, 4.6, 1.4],
        ['r', 9.1, 8.7, 5.8, 1.8]
      ],
      harbin: [
        ['r', 11.85, 0.6, 0.25, 1.4],
        ['r', 11.5, 0.9, 0.95, 0.25],
        ['p', 10.6, 2.0, 2.6, 2.6, '50% 0, 92% 55%, 76% 100%, 24% 100%, 8% 55%'],
        ['c', 10.0, 3.9, 3.8],
        ['r', 9.4, 5.8, 5.2, 4.7],
        ['c', 8.1, 6.5, 1.2],
        ['r', 8.2, 7.4, 1.0, 3.1],
        ['c', 14.7, 6.5, 1.2],
        ['r', 14.8, 7.4, 1.0, 3.1]
      ],
      lhasa: [
        ['p', 3.2, 7.6, 17.6, 2.9, '0 100%, 18% 62%, 40% 38%, 62% 22%, 84% 46%, 100% 70%, 100% 100%'],
        ['r', 6.5, 5.9, 11.0, 2.6],
        ['r', 9.4, 4.2, 5.2, 1.8],
        ['r', 9.8, 3.9, 1.3, 0.4],
        ['r', 12.9, 3.9, 1.3, 0.4]
      ],
      qingdao: [
        ['r', 11.9, 4.7, 0.35, 0.8],
        ['p', 10.5, 5.4, 3.1, 1.2, '50% 0, 100% 100%, 0 100%'],
        ['r', 10.7, 6.5, 2.7, 0.9],
        ['p', 9.9, 6.8, 4.3, 1.1, '50% 0, 100% 100%, 0 100%'],
        ['r', 10.4, 7.8, 3.2, 2.4],
        ['r', 8.6, 9.9, 6.8, 0.5]
      ],
      wuhan: [
        ['r', 11.85, 1.5, 0.3, 0.9],
        ['r', 11.5, 2.4, 1.0, 0.6],
        ['p', 10.5, 2.9, 3.0, 0.8, '50% 0, 100% 100%, 0 100%'],
        ['r', 10.9, 3.6, 2.2, 1.0],
        ['p', 10.0, 4.4, 4.0, 0.8, '50% 0, 100% 100%, 0 100%'],
        ['r', 10.4, 5.1, 3.2, 1.1],
        ['p', 9.4, 6.0, 5.2, 0.8, '50% 0, 100% 100%, 0 100%'],
        ['r', 9.8, 6.7, 4.4, 1.2],
        ['p', 8.8, 7.7, 6.4, 0.9, '50% 0, 100% 100%, 0 100%'],
        ['r', 9.3, 8.5, 5.4, 2.0]
      ],
      nanjing: [
        ['r', 5.4, 7.4, 1.4, 0.7],
        ['r', 7.6, 7.4, 1.4, 0.7],
        ['r', 9.8, 7.4, 1.4, 0.7],
        ['r', 13.0, 7.4, 1.4, 0.7],
        ['r', 15.2, 7.4, 1.4, 0.7],
        ['r', 17.4, 7.4, 1.2, 0.7],
        ['r', 5.4, 8.0, 13.2, 2.4],
        ['p', 10.0, 4.9, 4.2, 0.8, '50% 0, 100% 100%, 0 100%'],
        ['r', 10.6, 5.6, 3.0, 1.8]
      ],
      chengdu: [
        ['r', 11.85, 0.4, 0.3, 2.4],
        ['r', 10.5, 2.7, 3.0, 1.3, 0.6],
        ['r', 11.65, 3.9, 0.7, 6.6],
        ['r', 10.95, 6.2, 2.1, 0.5, 0.2]
      ],
      chongqing: [
        ['r', 11.6, 3.7, 0.35, 0.9],
        ['p', 10.2, 4.0, 3.6, 0.8, '50% 0, 100% 100%, 0 100%'],
        ['r', 10.0, 4.8, 4.0, 1.1],
        ['p', 9.3, 5.6, 5.4, 0.8, '50% 0, 100% 100%, 0 100%'],
        ['r', 9.2, 6.4, 5.6, 1.2],
        ['p', 8.4, 7.2, 7.2, 0.8, '50% 0, 100% 100%, 0 100%'],
        ['r', 8.4, 8.0, 7.2, 1.2],
        ['r', 8.0, 9.2, 8.0, 0.5],
        ['r', 8.0, 9.7, 0.35, 0.8],
        ['r', 10.7, 9.7, 0.35, 0.8],
        ['r', 13.4, 9.7, 0.35, 0.8],
        ['r', 15.6, 9.7, 0.35, 0.8]
      ],
      changsha: [
        ['r', 8.6, 3.2, 2.9, 7.3],
        ['r', 12.5, 4.2, 2.9, 6.3],
        ['r', 8.6, 9.0, 6.8, 1.5]
      ]
    };

    /** Coastal cities get a small sailboat on the foreground water. */
    var COASTAL = { shenzhen: true, qingdao: true, shanghai: true, guangzhou: true };

    /**
     * Optional per-city extras (filled by the local-only block):
     *   LANDMARK_BACKDROPS[id] = { opacity, shapes: [['p', x, y, w, h, clip]] }
     *   LANDMARK_FLYOVERS[id] = true  -> a few gulls drift across the sky
     */
    var LANDMARK_BACKDROPS = {};
    var LANDMARK_FLYOVERS = {};

    /** Minutes-of-day phase labels; first bound is exclusive. */
    var PHASES = [
      [270, 'lateNight'],
      [390, 'preDawn'],
      [540, 'morning'],
      [690, 'forenoon'],
      [810, 'noon'],
      [1020, 'afternoon'],
      [1140, 'dusk'],
      [1320, 'evening'],
      [1440, 'lateNight']
    ];

    function clamp(value, lo, hi) {
      return value < lo ? lo : value > hi ? hi : value;
    }

    /** One decimal, enough for CSS and stable across recomputations. */
    function num(value) {
      return Math.round(value * 10) / 10;
    }

    /** Minutes-of-day -> "HH:MM". */
    function fmtClock(minutes) {
      var m = ((Math.round(minutes) % 1440) + 1440) % 1440;
      var h = Math.floor(m / 60);
      var r = m % 60;
      return (h < 10 ? '0' : '') + h + ':' + (r < 10 ? '0' : '') + r;
    }

    /** Interpolate hue along the shortest arc. */
    function hueLerp(from, to, t) {
      var delta = ((to - from) % 360 + 540) % 360 - 180;
      return from + delta * t;
    }

    /**
     * NOAA-style solar noon / sunrise / sunset for one date and place, in local
     * clock minutes. Null sunrise/sunset means polar day or night.
     */
    function solarTimes(date, lat, lon) {
      var start = new Date(date.getFullYear(), 0, 0);
      var n = Math.floor((date - start) / 86400000);
      var gamma = 2 * Math.PI / 365 * (n - 1 + (date.getHours() - 12) / 24);
      var eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
        - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
      var decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
        - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
        - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
      var tz = -date.getTimezoneOffset();
      var noon = 720 - 4 * lon - eqtime + tz;
      var latR = lat * Math.PI / 180;
      var cosH = Math.cos(90.833 * Math.PI / 180) / (Math.cos(latR) * Math.cos(decl))
        - Math.tan(latR) * Math.tan(decl);
      if (cosH > 1) return { noon: noon, sunrise: null, sunset: null };
      if (cosH < -1) return { noon: noon, sunrise: noon - 720, sunset: noon + 720 };
      var ha = Math.acos(cosH) * 180 / Math.PI;
      return { noon: noon, sunrise: noon - 4 * ha, sunset: noon + 4 * ha };
    }

    /** Nominal anchors of the colour curve: sunrise 07:30, sunset 19:00. */
    var CURVE_SUNRISE = 450;
    var CURVE_SUNSET = 1140;

    /**
     * Map local clock minutes onto the curve's nominal day using the real
     * sunrise/sunset: daylight stretches or shrinks the 07:30-19:00 span, and
     * the night fills the rest. Without valid times the clock is used as-is.
     */
    function solarWarp(minutes, times, dayLength) {
      var cycle = dayLength || 1440;
      var m = ((minutes % cycle) + cycle) % cycle;
      if (!times || times.sunrise === null || times.sunset === null) return m / cycle * 1440;
      var sr = times.sunrise;
      var ss = times.sunset;
      var dayLen = clamp(ss - sr, 60, cycle - 60);
      var nightLen = cycle - dayLen;
      var nominalDay = CURVE_SUNSET - CURVE_SUNRISE;
      var nominalNight = 1440 - nominalDay;
      if (m >= sr && m < ss) {
        return CURVE_SUNRISE + (m - sr) / dayLen * nominalDay;
      }
      var since = ((m - ss) % cycle + cycle) % cycle;
      return (CURVE_SUNSET + since / nightLen * nominalNight) % 1440;
    }

    function sampleAt(minutes, stops) {
      var m = ((minutes % 1440) + 1440) % 1440;
      var curve = stops || STOPS;
      var i = 0;
      while (i < curve.length - 2 && curve[i + 1].m <= m) i++;
      var a = curve[i];
      var b = curve[i + 1];
      var span = Math.max(1, b.m - a.m);
      var t = m <= a.m ? 0 : clamp((m - a.m) / span, 0, 1);
      return {
        hue: hueLerp(a.h, b.h, t),
        sat: a.s + (b.s - a.s) * t,
        dl: a.dl + (b.dl - a.dl) * t
      };
    }

    /** Mars: rust, ochre and violet instead of Earth's blues. Same nominal clock. */
    var MARS_STOPS = [
      { m: 0, h: 328, s: 0.30, dl: -0.2 },
      { m: 180, h: 345, s: 0.34, dl: -0.15 },
      { m: 300, h: 10, s: 0.42, dl: 0.0 },
      { m: 420, h: 24, s: 0.55, dl: 0.4 },
      { m: 450, h: 40, s: 0.62, dl: 0.6 },
      { m: 510, h: 28, s: 0.45, dl: 0.6 },
      { m: 570, h: 18, s: 0.50, dl: 0.8 },
      { m: 720, h: 12, s: 0.52, dl: 1.0 },
      { m: 900, h: 18, s: 0.50, dl: 0.8 },
      { m: 1000, h: 28, s: 0.56, dl: 0.5 },
      { m: 1090, h: 42, s: 0.62, dl: 0.2 },
      { m: 1140, h: 36, s: 0.66, dl: 0.0 },
      { m: 1180, h: 18, s: 0.58, dl: -0.1 },
      { m: 1260, h: 348, s: 0.46, dl: -0.2 },
      { m: 1320, h: 334, s: 0.38, dl: -0.2 },
      { m: 1440, h: 328, s: 0.30, dl: -0.2 }
    ];

    var MARS_SOL = 1479.6;          // minutes in one Martian sol (24h 39m 36s)
    var MARS_TILT = 25.19 * Math.PI / 180;
    var MARS_YEAR_DAYS = 686.98;

    /**
     * Mars: solar declination from areocentric solar longitude (Ls), a
     * mean-orbit approximation; sunrise/sunset in minutes of a Martian sol.
     * The local clock's time-of-day is used as the sol's time-of-day.
     */
    function marsTimes(date, lat) {
      var localMinutes = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
      var solMinutes = localMinutes / 1440 * MARS_SOL;
      var days = (date.getTime() - Date.UTC(2024, 11, 12)) / 86400000;
      var ls = ((days / MARS_YEAR_DAYS) * 2 * Math.PI) % (2 * Math.PI);
      var decl = Math.asin(Math.sin(MARS_TILT) * Math.sin(ls));
      var latR = lat * Math.PI / 180;
      var cosH = -Math.tan(latR) * Math.tan(decl);
      var noon = MARS_SOL / 2;
      if (cosH > 1) return { minutes: solMinutes, sunrise: null, sunset: null, dayLength: MARS_SOL };
      if (cosH < -1) return { minutes: solMinutes, sunrise: 0, sunset: MARS_SOL, dayLength: MARS_SOL };
      var ha = Math.acos(cosH) * 180 / Math.PI;
      var half = ha / 360 * MARS_SOL;
      return { minutes: solMinutes, sunrise: noon - half, sunset: noon + half, dayLength: MARS_SOL };
    }

    /**
     * Map a WMO weather code to a tint modifier. `kind` doubles as the locale
     * key suffix; an empty kind means "no reading yet".
     */
    function weatherKind(code) {
      if (code === null || code === undefined) return { kind: '', sMul: 1, dl: 0 };
      var n = Number(code);
      if (n === 0 || n === 1) return { kind: 'clear', sMul: 1.05, dl: 0.3 };
      if (n === 2) return { kind: 'partly', sMul: 0.85, dl: 0 };
      if (n === 3) return { kind: 'overcast', sMul: 0.5, dl: 0.6 };
      if (n === 45 || n === 48) {
        return { kind: 'fog', sMul: 0.3, dl: 1.2, hMix: { to: 205, t: 0.45 } };
      }
      if (n === 51 || n === 53 || n === 55) {
        return { kind: 'rain', sMul: 0.8, dl: 0.2, hMix: { to: 208, t: 0.3 } };
      }
      if ((n >= 61 && n <= 67) || n === 80 || n === 81 || n === 82) {
        return { kind: 'rain', sMul: 0.85, dl: 0.3, hMix: { to: 212, t: 0.45 } };
      }
      if ((n >= 71 && n <= 77) || n === 85 || n === 86) {
        return { kind: 'snow', sMul: 0.4, dl: 1.4, hMix: { to: 200, t: 0.55 } };
      }
      if (n >= 95 && n <= 99) {
        return { kind: 'storm', sMul: 1.0, dl: -0.8, hMix: { to: 275, t: 0.55 } };
      }
      return { kind: '', sMul: 1, dl: 0 };
    }

    function phaseKey(minutes) {
      for (var i = 0; i < PHASES.length; i++) {
        if (minutes < PHASES[i][0]) return PHASES[i][1];
      }
      return 'lateNight';
    }

    function cssHsl(hue, sat, light) {
      return 'hsl(' + num(((hue % 360) + 360) % 360) + ' ' + num(clamp(sat, 0, 0.85) * 100) +
        '% ' + num(light) + '%)';
    }

    /**
     * Build the override layer for one moment.
     * @param {Date} date
     * @param {{code?: number|null}|null} weather latest reading, or null
     * @returns {{tokens: Record<string, {light: string, dark: string}>, phase: string, hue: number, sat: number}}
     */
    function buildTokens(date, weather, place) {
      var isMars = !!(place && place.kind === 'mars');
      var minutes = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
      var times = null;
      var dayLength = 1440;
      if (isMars) {
        var mt = marsTimes(date, place.lat);
        times = { sunrise: mt.sunrise, sunset: mt.sunset };
        minutes = mt.minutes;
        dayLength = mt.dayLength;
      } else if (place && typeof place.lat === 'number' && typeof place.lon === 'number') {
        times = solarTimes(date, place.lat, place.lon);
      }
      var effective = times ? solarWarp(minutes, times, dayLength) : minutes / dayLength * 1440;
      var sample = sampleAt(effective, isMars ? MARS_STOPS : STOPS);
      var wk = isMars
        ? { kind: '', sMul: 1, dl: 0 }
        : weatherKind(weather && typeof weather.code === 'number' ? weather.code : null);
      var hue = sample.hue;
      if (wk.hMix) hue = hueLerp(hue, wk.hMix.to, wk.hMix.t);
      // Keep the exported angle canonical; the lerp arc may land just below 0.
      hue = ((hue % 360) + 360) % 360;
      var sat = clamp(sample.sat * wk.sMul, 0, 0.85);
      var tokens = {};
      for (var name in SURFACES) {
        if (!Object.prototype.hasOwnProperty.call(SURFACES, name)) continue;
        var surface = SURFACES[name];
        var lightL = clamp(surface.light[0] + sample.dl + wk.dl, 88, 99);
        var darkL = clamp(surface.dark[0] + sample.dl + wk.dl, 4, 30);
        tokens[name] = {
          light: cssHsl(hue, sat * surface.light[1], lightL),
          dark: cssHsl(hue, sat * surface.dark[1], darkL)
        };
      }
      var result = {
        tokens: tokens,
        phase: phaseKey(effective),
        hue: hue,
        sat: sat,
        sunrise: null,
        sunset: null
      };
      if (times && times.sunrise !== null && times.sunset !== null) {
        result.sunrise = times.sunrise / dayLength * 1440;
        result.sunset = times.sunset / dayLength * 1440;
      }
      return result;
    }
    /* @sky-tint-engine:end */

    // ---------------------------------------------------------------- locales
    var DICT_ZH = {
      'phase.lateNight': '深夜',
      'phase.preDawn': '凌晨',
      'phase.morning': '清晨',
      'phase.forenoon': '上午',
      'phase.noon': '正午',
      'phase.afternoon': '午后',
      'phase.dusk': '黄昏',
      'phase.evening': '夜晚',
      'wx.clear': '晴',
      'wx.partly': '多云',
      'wx.overcast': '阴',
      'wx.fog': '雾',
      'wx.rain': '雨',
      'wx.snow': '雪',
      'wx.storm': '雷雨',
      'wx.loading': '天气读取中',
      'wx.unknown': '天气未接入',
      'wx.stale': '天气待更新',
      'city.shenzhen': '深圳',
      'city.qingdao': '青岛',
      'city.changsha': '长沙',
      'city.chengdu': '成都',
      'city.chongqing': '重庆',
      'city.xian': '西安',
      'city.wuhan': '武汉',
      'city.hangzhou': '杭州',
      'city.nanjing': '南京',
      'city.shanghai': '上海',
      'city.beijing': '北京',
      'city.harbin': '哈尔滨',
      'city.guangzhou': '广州',
      'city.lhasa': '拉萨',
      'city.mars': '火星',
      'city.timeOnly': '只看时辰',
      'city.plain': '恢复主题原色',
      'city.add': '＋ 添加城市',
      'city.customHint': '填城市名和经纬度（小数），只存本机浏览器',
      'city.namePh': '城市名（最多 10 字）',
      'city.latPh': '纬度，如 25.04',
      'city.lonPh': '经度，如 102.72',
      'city.save': '保存',
      'city.cancel': '取消',
      'city.remove': '删除',
      'city.errName': '名称不能为空，最多 10 个字',
      'city.errCoords': '经纬度需为数字：纬度 -90~90，经度 -180~180',
      'chip.title': '选天气城市，或收起天色',
      'chip.sun': '日出/日落'
    };

    var DICT_EN = {
      'phase.lateNight': 'Late night',
      'phase.preDawn': 'Pre-dawn',
      'phase.morning': 'Morning',
      'phase.forenoon': 'Forenoon',
      'phase.noon': 'Noon',
      'phase.afternoon': 'Afternoon',
      'phase.dusk': 'Dusk',
      'phase.evening': 'Evening',
      'wx.clear': 'Clear',
      'wx.partly': 'Partly cloudy',
      'wx.overcast': 'Overcast',
      'wx.fog': 'Fog',
      'wx.rain': 'Rain',
      'wx.snow': 'Snow',
      'wx.storm': 'Thunderstorm',
      'wx.loading': 'Reading weather',
      'wx.unknown': 'No weather yet',
      'wx.stale': 'Weather out of date',
      'city.shenzhen': 'Shenzhen',
      'city.qingdao': 'Qingdao',
      'city.changsha': 'Changsha',
      'city.chengdu': 'Chengdu',
      'city.chongqing': 'Chongqing',
      'city.xian': "Xi'an",
      'city.wuhan': 'Wuhan',
      'city.hangzhou': 'Hangzhou',
      'city.nanjing': 'Nanjing',
      'city.shanghai': 'Shanghai',
      'city.beijing': 'Beijing',
      'city.harbin': 'Harbin',
      'city.guangzhou': 'Guangzhou',
      'city.lhasa': 'Lhasa',
      'city.mars': 'Mars',
      'city.timeOnly': 'Time of day only',
      'city.plain': 'Restore theme colors',
      'city.add': '+ Add city',
      'city.customHint': 'Name and decimal lat/lon; stored in this browser only',
      'city.namePh': 'City name (max 10 chars)',
      'city.latPh': 'Latitude, e.g. 25.04',
      'city.lonPh': 'Longitude, e.g. 102.72',
      'city.save': 'Save',
      'city.cancel': 'Cancel',
      'city.remove': 'Delete',
      'city.errName': 'Name is required (max 10 characters)',
      'city.errCoords': 'Latitude must be -90..90 and longitude -180..180',
      'chip.title': 'Pick a weather city, or turn the tint off',
      'chip.sun': 'Sunrise/sunset'
    };

        var ALL_CITIES = CITIES.concat(typeof PERSONAL_CITIES === 'undefined' ? [] : PERSONAL_CITIES);

    /** Cities the user added locally via the chip menu; kept per browser. */
    var CUSTOM_KEY = 'dsh-sky-tint:custom-cities';
    function loadCustomCities() {
      try {
        var raw = window.localStorage.getItem(CUSTOM_KEY);
        var list = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(list)) return [];
        return list.filter(function (c) {
          return c && typeof c.id === 'string' && typeof c.name === 'string' &&
            typeof c.lat === 'number' && typeof c.lon === 'number' &&
            c.lat >= -90 && c.lat <= 90 && c.lon >= -180 && c.lon <= 180;
        });
      } catch (err) { return []; }
    }
    function saveCustomCities() {
      try { window.localStorage.setItem(CUSTOM_KEY, JSON.stringify(customCities)); } catch (err) { /* ignore */ }
    }
    var customCities = loadCustomCities();
    function rebuildCities() {
      ALL_CITIES = CITIES.concat(typeof PERSONAL_CITIES === 'undefined' ? [] : PERSONAL_CITIES).concat(customCities);
    }
    rebuildCities();
    function cityLabel(id) {
      for (var i = 0; i < ALL_CITIES.length; i++) {
        if (ALL_CITIES[i].id === id) return ALL_CITIES[i].name || translate('city.' + id);
      }
      return translate('city.' + id);
    }

    /**
     * The chip's own shell. DSH 0.3 restyles (and can flatten) the dock row, so the
     * pill look must not depend on whatever the host applies to buttons there:
     * a class with !important wins over both the host stylesheet and any reset,
     * while the colors come from our own light/dark values.
     */
    var CHIP_CSS =
      '.dsh-sky-chip{' +
      'display:inline-flex!important;align-items:center!important;gap:6px!important;' +
      'height:22px!important;padding:0 9px 0 7px!important;' +
      'border:1px solid var(--dsh-sky-border)!important;border-radius:999px!important;' +
      'background:var(--dsh-sky-bg)!important;color:var(--dsw-alias-label-secondary)!important;' +
      'font:inherit!important;font-size:12px!important;line-height:20px!important;' +
      'cursor:pointer!important;white-space:nowrap!important;flex:0 0 auto!important;' +
      'box-shadow:0 1px 2px rgba(0,0,0,.12)!important}' +
      '.dsh-sky-chip:hover{background:var(--dsh-sky-hover)!important}' +
      '.dsh-sky-chip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary)!important;outline-offset:1px!important}' +
      '@keyframes dsh-sky-phobos{0%,100%{transform:translate(0,0)}25%{transform:translate(2.5px,-1px)}50%{transform:translate(5px,0)}75%{transform:translate(2.5px,1px)}}' +
      '@keyframes dsh-sky-deimos{0%,100%{transform:translate(0,0)}25%{transform:translate(-2px,-1px)}50%{transform:translate(-4px,0)}75%{transform:translate(-2px,1px)}}' +
      '.dsh-sky-phobos{animation:dsh-sky-phobos 7s ease-in-out infinite}' +
      '.dsh-sky-deimos{animation:dsh-sky-deimos 12s ease-in-out infinite}' +
      '@keyframes dsh-sky-breathe{0%,100%{opacity:1}50%{opacity:.62}}' +
      '.dsh-sky-landmark{animation:dsh-sky-breathe 3.2s ease-in-out infinite}' +
      '@keyframes dsh-sky-fall{0%{transform:translateY(-1.2px);opacity:0}30%{opacity:.7}100%{transform:translateY(6.5px);opacity:0}}' +
      '.dsh-sky-rain{animation:dsh-sky-fall 1.1s linear infinite}' +
      '.dsh-sky-snow{animation:dsh-sky-fall 3.6s linear infinite}' +
      '@keyframes dsh-sky-twinkle{0%,100%{opacity:.9}50%{opacity:.25}}' +
      '.dsh-sky-star{animation:dsh-sky-twinkle 3.4s ease-in-out infinite}' +
      '@keyframes dsh-sky-moonbeat{0%,100%{opacity:.9}50%{opacity:.7}}' +
      '.dsh-sky-moon{animation:dsh-sky-moonbeat 6s ease-in-out infinite}' +
      '@keyframes dsh-sky-gullfly{0%{transform:translateX(0);opacity:0}10%{opacity:.9}80%{opacity:.9}100%{transform:translateX(-26px);opacity:0}}' +
      '.dsh-sky-gull{animation:dsh-sky-gullfly 9s linear infinite}' +
      '@media (prefers-reduced-motion:reduce){.dsh-sky-phobos,.dsh-sky-deimos,.dsh-sky-landmark,.dsh-sky-rain,.dsh-sky-snow,.dsh-sky-star,.dsh-sky-moon,.dsh-sky-gull{animation:none!important}}';

    // ------------------------------------------------------------- constants
    var NS = 'dsh-sky-tint';
    var SOURCE = 'dsh-sky-tint';
    var STORAGE_KEY = 'dsh-sky-tint:city';
    var WEATHER_URL = 'https://api.open-meteo.com/v1/forecast';
    var WEATHER_EVERY = 20 * 60 * 1000;
    var STALE_AFTER = 30 * 60 * 1000;
    var REPAINT_EVERY = 60 * 1000;
    var FETCH_TIMEOUT = 8000;

    // ------------------------------------------------------------- plugin bag
    var ctxRef = null;
    var translate = function (key) { return key; };
    var layerDispose = null;
    var weather = null;
    var weatherState = 'idle';
    var disposed = false;
    var painting = false;
    var listeners = [];
    var state = {
      phase: 'noon', wx: '', temp: null, city: 'shenzhen', hue: 204, sat: 0.5,
      weatherFailed: false, stale: false, dark: false, sunrise: null, sunset: null, offworld: false
    };

    function subscribe(fn) {
      listeners.push(fn);
      return function () {
        var at = listeners.indexOf(fn);
        if (at >= 0) listeners.splice(at, 1);
      };
    }

    function notify() {
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](); } catch (err) { console.error('[sky-tint] listener failed:', err); }
      }
    }

    /** Stored choice: a city id, 'timeonly', or 'plain' (no tint at all). */
    function readCity() {
      try {
        var stored = window.localStorage.getItem(STORAGE_KEY);
        if (stored === 'plain' || stored === 'off') return 'plain';
        if (stored === 'timeonly') return 'timeonly';
        for (var i = 0; i < ALL_CITIES.length; i++) {
          if (ALL_CITIES[i].id === stored) return stored;
        }
      } catch (err) { /* private mode or storage disabled: fall through */ }
      return 'shenzhen';
    }

    function writeCity(id) {
      try { window.localStorage.setItem(STORAGE_KEY, id); } catch (err) { /* ignore */ }
    }

    function cityById(id) {
      for (var i = 0; i < CITIES.length; i++) {
        if (ALL_CITIES[i].id === id) return ALL_CITIES[i];
      }
      return ALL_CITIES[0];
    }

    function currentScheme() {
      try { return ctxRef.theme.getTheme().active.colorScheme; } catch (err) { return 'light'; }
    }

    /** Remove the layer without letting its `theme/change` echo repaint. */
    function removeLayer() {
      if (!layerDispose) return;
      var dispose = layerDispose;
      layerDispose = null;
      painting = true;
      try { dispose(); } catch (err) { /* already replaced */ } finally { painting = false; }
    }

    /**
     * Recompute and stack the color layer. Re-calling `overrideTokens` with the
     * same source replaces that source's layer, so no manual teardown is due.
     */
    function paint() {
      if (disposed) return;
      var id = readCity();
      state.city = id;
      var place = null;
      state.offworld = false;
      if (id !== 'plain') {
        var placeCity = id === 'timeonly' ? CITIES[0] : cityById(id);
        place = { lat: placeCity.lat, lon: placeCity.lon, kind: placeCity.kind };
        state.offworld = placeCity.kind === 'mars';
      }
      var built = buildTokens(new Date(), weather, place);
      var stale = !!(weather && weather.at && Date.now() - weather.at > STALE_AFTER);
      state.phase = built.phase;
      state.hue = built.hue;
      state.sat = built.sat;
      state.sunrise = built.sunrise;
      state.sunset = built.sunset;
      state.stale = stale;
      state.wx = weather && !stale ? weatherKind(weather.code).kind : '';
      state.temp = weather && !stale && typeof weather.temp === 'number' ? weather.temp : null;
      state.weatherFailed = weatherState === 'failed';
      state.dark = currentScheme() === 'dark';
      if (id === 'plain') {
        removeLayer();
      } else {
        painting = true;
        try {
          layerDispose = ctxRef.theme.overrideTokens(SOURCE, built.tokens);
        } catch (err) {
          console.error('[sky-tint] could not stack the token layer:', err);
        } finally {
          painting = false;
        }
      }
      notify();
    }

    /** Read the current sky once; silent failure keeps the time-only tint. */
    function loadWeather() {
      if (disposed) return;
      var id = readCity();
      state.city = id;
      var city = cityById(id);
      if (id === 'plain' || id === 'timeonly' || city.kind === 'mars') {
        weather = null;
        weatherState = 'idle';
        paint();
        return;
      }
      if (!weather) weatherState = 'loading';
      var url = WEATHER_URL + '?latitude=' + city.lat + '&longitude=' + city.lon +
        '&current=temperature_2m,weather_code&timezone=auto';
      var controller = null;
      var timeout = null;
      try {
        controller = window.AbortController ? new window.AbortController() : null;
        if (controller) {
          timeout = window.setTimeout(function () {
            try { controller.abort(); } catch (err) { /* ignore */ }
          }, FETCH_TIMEOUT);
        }
        window.fetch(url, {
          signal: controller ? controller.signal : undefined,
          headers: { accept: 'application/json' },
          cache: 'no-store'
        }).then(function (response) {
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.json();
        }).then(function (payload) {
          if (disposed) return;
          var current = payload && payload.current;
          if (!current || typeof current.weather_code !== 'number') {
            throw new Error('unexpected payload');
          }
          weather = {
            code: current.weather_code,
            temp: typeof current.temperature_2m === 'number' ? Math.round(current.temperature_2m) : null,
            at: Date.now()
          };
          weatherState = 'ok';
          paint();
        }).catch(function (err) {
          if (!disposed) {
            if (!weather) weatherState = 'failed';
            paint();
            console.warn('[sky-tint] weather unavailable:', err && err.message ? err.message : err);
          }
        }).then(function () {
          if (timeout !== null) { window.clearTimeout(timeout); timeout = null; }
        });
      } catch (err) {
        if (timeout !== null) { window.clearTimeout(timeout); timeout = null; }
        console.warn('[sky-tint] weather request could not start:', err && err.message ? err.message : err);
      }
    }

    // ------------------------------------------------------------------ chip
    function SkyChip() {
      var tick = React.useState(0);
      var force = tick[1];
      React.useEffect(function () {
        return subscribe(function () { force(function (n) { return n + 1; }); });
      }, []);

      var st = state;
      var status;
      if (st.city === 'plain') {
        status = translate('city.plain');
      } else {
        var parts = [translate('phase.' + st.phase)];
        if (st.city === 'timeonly') {
          parts.push(translate('city.timeOnly'));
        } else if (st.offworld) {
          /* Mars: no weather layer to report. */
        } else if (st.wx) {
          parts.push(translate('wx.' + st.wx) + (st.temp === null ? '' : ' ' + st.temp + '\u00b0C'));
        } else if (st.stale) {
          parts.push(translate('wx.stale'));
        } else if (st.weatherFailed) {
          parts.push(translate('wx.unknown'));
        } else {
          parts.push(translate('wx.loading'));
        }
        if (st.city !== 'timeonly') parts.push(cityLabel(st.city));
        status = parts.join(' \u00b7 ');
      }

      var spec = CITY_SKYLINE[st.city] || CITY_SKYLINE.shenzhen;
      var fill = st.city === 'plain'
        ? 'var(--dsw-alias-label-tertiary)'
        : 'hsl(' + num(st.hue) + ' 42% ' + (st.dark ? 66 : 43) + '%)';

      /**
       * Flat skyline: flex bars (plain HTML, no SVG namespace concerns) plus
       * one CSS-drawn landmark. The wrapper owns the 20x12 canvas.
       */
      function markChildren() {
        var children = [];
        var count = spec.bars.length;
        var step = 100 / count;
        var bespoke = LANDMARK_SHAPES[st.city] || null;
        var plainMode = st.city === 'plain';
        if (spec.mark === 'mars') {
          // Distant dune ridges first, then Olympus Mons: a broad shield
          // volcano with a caldera notch cut into its summit.
          children.push(h('span', {
            key: 'dunes',
            style: {
              position: 'absolute', inset: 0, background: fill, opacity: 0.5,
              clipPath: 'polygon(0 100%, 0 84%, 12% 80%, 22% 88%, 34% 74%, 46% 82%, 58% 70%, 70% 82%, 82% 76%, 92% 84%, 100% 80%, 100% 100%)'
            }
          }));
          children.push(h('span', {
            key: 'olympus',
            style: {
              position: 'absolute', inset: 0, background: fill,
              clipPath: 'polygon(0 100%, 0 92%, 10% 88%, 20% 78%, 30% 62%, 38% 46%, 42% 38%, 46% 34%, 48% 40%, 50% 42%, 52% 40%, 54% 34%, 58% 38%, 62% 46%, 67% 60%, 72% 76%, 78% 88%, 86% 94%, 100% 96%, 100% 100%)'
            }
          }));
          // A rover parked on the lower right dune: body, mast with camera
          // head, and three wheels. The lowered right slope keeps it legible.
          children.push(h('span', {
            key: 'rover-body',
            style: { position: 'absolute', left: 17.0, top: 6.9, width: 4.8, height: 2.0, borderRadius: 0.7, background: fill }
          }));
          children.push(h('span', {
            key: 'rover-mast',
            style: { position: 'absolute', left: 19.5, top: 5.6, width: 0.6, height: 1.4, background: fill }
          }));
          children.push(h('span', {
            key: 'rover-head',
            style: { position: 'absolute', left: 18.9, top: 5.0, width: 1.8, height: 0.9, borderRadius: 1, background: fill }
          }));
          var roverWheels = [16.9, 18.7, 20.5];
          for (var wi = 0; wi < roverWheels.length; wi++) {
            children.push(h('span', {
              key: 'rover-wheel-' + wi,
              style: { position: 'absolute', left: roverWheels[wi], top: 8.5, width: 1.4, height: 1.4, borderRadius: '50%', background: fill }
            }));
          }
          // The two moons: Phobos the larger one on the left, Deimos the
          // smaller one on the right.
          children.push(h('span', {
            key: 'phobos',
            className: 'dsh-sky-phobos',
            style: {
              position: 'absolute', left: 3.2, top: 2.2, width: 3.2, height: 3.2,
              borderRadius: '50%', background: fill, opacity: 0.95
            }
          }));
          children.push(h('span', {
            key: 'deimos',
            className: 'dsh-sky-deimos',
            style: {
              position: 'absolute', left: 15.6, top: 1.2, width: 2, height: 2,
              borderRadius: '50%', background: fill, opacity: 0.8
            }
          }));
          return children;
        }
        if (spec.mark === 'peak') {
          children.push(h('span', {
            key: 'peak',
            style: {
              position: 'absolute', left: -2, bottom: 0, width: 0, height: 0,
              borderLeft: '9px solid transparent',
              borderRight: '9px solid transparent',
              borderBottom: '7px solid ' + fill,
              opacity: 0.5
            }
          }));
        }
        // Optional far backdrop (e.g. a hazy mountain ridge) behind everything.
        var backdrop = LANDMARK_BACKDROPS[st.city];
        if (backdrop && !plainMode) {
          for (var di = 0; di < backdrop.shapes.length; di++) {
            var bs = backdrop.shapes[di];
            if (bs[0] === 'p') {
              children.push(h('span', {
                key: 'bd' + di,
                style: {
                  position: 'absolute', left: bs[1], top: bs[2], width: bs[3], height: bs[4],
                  background: fill, opacity: backdrop.opacity,
                  clipPath: 'polygon(' + bs[5] + ')'
                }
              }));
            }
          }
        }
        for (var i = 0; i < count; i++) {
          children.push(h('span', {
            key: 'b' + i,
            style: {
              flex: '1 0 0',
              height: (spec.bars[i] / 12 * 100) + '%',
              background: fill,
              borderRadius: 1,
              alignSelf: 'flex-end',
              opacity: bespoke ? 0.55 : 1
            }
          }));
        }
        var mid = spec.at * step + step / 2;
        var barPct = (spec.bars[spec.at] / 12) * 100;
        if (spec.mark === 'spire') {
          children.push(h('span', {
            key: 'mark',
            style: {
              position: 'absolute', left: 'calc(' + mid + '% - 1px)',
              bottom: barPct + '%', width: 2, height: 5, background: fill
            }
          }));
        } else if (spec.mark === 'roof') {
          children.push(h('span', {
            key: 'mark',
            style: {
              position: 'absolute', left: 'calc(' + mid + '% - 3.5px)',
              bottom: barPct + '%', width: 0, height: 0,
              borderLeft: '3.5px solid transparent',
              borderRight: '3.5px solid transparent',
              borderBottom: '4px solid ' + fill
            }
          }));
        } else if (spec.mark === 'dome') {
          children.push(h('span', {
            key: 'mark',
            style: {
              position: 'absolute', left: 'calc(' + mid + '% - 3.5px)',
              bottom: barPct + '%', width: 7, height: 4,
              borderRadius: '4px 4px 0 0', background: fill
            }
          }));
        }

        // City-specific landmark (Earth). Drawn at full strength over the
        // dimmed generic backdrop, and breathing slowly while selected.
        if (bespoke) {
          for (var li = 0; li < bespoke.length; li++) {
            var shape = bespoke[li];
            var shapeStyle = { position: 'absolute', background: fill };
            if (shape[0] === 'c') {
              shapeStyle.left = shape[1]; shapeStyle.top = shape[2];
              shapeStyle.width = shape[3]; shapeStyle.height = shape[3];
              shapeStyle.borderRadius = '50%';
            } else if (shape[0] === 'p') {
              shapeStyle.left = shape[1]; shapeStyle.top = shape[2];
              shapeStyle.width = shape[3]; shapeStyle.height = shape[4];
              shapeStyle.clipPath = 'polygon(' + shape[5] + ')';
            } else {
              shapeStyle.left = shape[1]; shapeStyle.top = shape[2];
              shapeStyle.width = shape[3]; shapeStyle.height = shape[4];
              if (shape[5]) shapeStyle.borderRadius = shape[5];
            }
            children.push(h('span', { key: 'lm' + li, className: 'dsh-sky-landmark', style: shapeStyle }));
          }
        }

        // Foreground sailboat for coastal cities.
        if (COASTAL[st.city] && !plainMode) {
          children.push(h('span', {
            key: 'sail',
            style: {
              position: 'absolute', left: 1.2, top: 7.0, width: 1.7, height: 2.6,
              background: fill, clipPath: 'polygon(58% 0, 100% 100%, 0 100%)'
            }
          }));
          children.push(h('span', {
            key: 'mast',
            style: { position: 'absolute', left: 2.95, top: 6.8, width: 0.25, height: 2.9, background: fill }
          }));
          children.push(h('span', {
            key: 'hull',
            style: {
              position: 'absolute', left: 0.4, top: 9.65, width: 3.7, height: 0.8,
              background: fill, clipPath: 'polygon(0 20%, 100% 20%, 82% 100%, 16% 100%)'
            }
          }));
        }

        // Night sky: a small moon and a few stars.
        var nightish = st.phase === 'evening' || st.phase === 'lateNight' || st.phase === 'preDawn';
        if (nightish && !plainMode) {
          children.push(h('span', {
            key: 'moon',
            className: 'dsh-sky-moon',
            style: {
              position: 'absolute', left: 19.0, top: 0.8, width: 2.4, height: 2.4,
              borderRadius: '50%', background: fill, opacity: 0.85,
              boxShadow: '0 0 3px ' + fill
            }
          }));
          var starSpots = [[3.4, 0.9], [7.6, 0.5], [15.2, 1.1], [21.9, 2.6]];
          for (var si = 0; si < starSpots.length; si++) {
            children.push(h('span', {
              key: 'star' + si,
              className: 'dsh-sky-star',
              style: {
                position: 'absolute', left: starSpots[si][0], top: starSpots[si][1],
                width: 1, height: 1, borderRadius: '50%', background: fill,
                opacity: 0.8, animationDelay: (si * 0.7) + 's'
              }
            }));
          }
        }

        // Weather vignette driven by the live reading (never shown when stale).
        if (st.wx === 'rain' || st.wx === 'storm') {
          var rainX = [4.2, 8.8, 13.2, 17.6, 21.2];
          for (var ri = 0; ri < rainX.length; ri++) {
            children.push(h('span', {
              key: 'rain' + ri,
              className: 'dsh-sky-rain',
              style: {
                position: 'absolute', left: rainX[ri], top: 1.2, width: 0.45, height: 2.6,
                borderRadius: 0.3, background: fill, opacity: 0.55,
                animationDelay: (ri * 0.23) + 's'
              }
            }));
          }
        } else if (st.wx === 'snow') {
          var snowX = [3.4, 7.8, 12.4, 16.8, 20.4, 22.2];
          for (var ni = 0; ni < snowX.length; ni++) {
            children.push(h('span', {
              key: 'snow' + ni,
              className: 'dsh-sky-snow',
              style: {
                position: 'absolute', left: snowX[ni], top: 0.8 + (ni % 3) * 1.2,
                width: 1.1, height: 1.1, borderRadius: '50%', background: fill,
                opacity: 0.8, animationDelay: (ni * 0.6) + 's'
              }
            }));
          }
        } else if (st.wx === 'fog') {
          children.push(h('span', {
            key: 'fog',
            style: {
              position: 'absolute', left: -1, top: 5.4, width: 26, height: 3.4,
              borderRadius: 2, background: fill, opacity: 0.22
            }
          }));
        }

        // Optional fly-over gulls, gliding right to left.
        if (LANDMARK_FLYOVERS[st.city] && !plainMode) {
          for (var gi = 0; gi < 3; gi++) {
            children.push(h('span', {
              key: 'gull' + gi,
              className: 'dsh-sky-gull',
              style: {
                position: 'absolute', left: 18.2, top: 2.2 + gi * 1.9, width: 2.8, height: 1.6,
                animationDelay: (gi * 3.2) + 's', animationDuration: (8.5 + gi * 1.4) + 's'
              }
            }, [
              h('span', {
                key: 'l',
                style: {
                  position: 'absolute', left: 0, top: 0.5, width: 1.9, height: 0.5,
                  borderRadius: 0.4, background: fill, transform: 'rotate(24deg)'
                }
              }),
              h('span', {
                key: 'r',
                style: {
                  position: 'absolute', right: 0, top: 0.5, width: 1.9, height: 0.5,
                  borderRadius: 0.4, background: fill, transform: 'rotate(-24deg)'
                }
              })
            ]));
          }
        }
        return children;
      }

      var openPair = React.useState(false);
      var open = openPair[0];
      var setOpen = openPair[1];
      var wrapRef = React.useRef(null);
      var formPair = React.useState(false);
      var formOpen = formPair[0];
      var setFormOpen = formPair[1];
      var fnamePair = React.useState('');
      var fName = fnamePair[0];
      var setFName = fnamePair[1];
      var flatPair = React.useState('');
      var fLat = flatPair[0];
      var setFLat = flatPair[1];
      var flonPair = React.useState('');
      var fLon = flonPair[0];
      var setFLon = flonPair[1];
      var ferrPair = React.useState('');
      var fErr = ferrPair[0];
      var setFErr = ferrPair[1];

      React.useEffect(function () {
        if (!open) return;
        function onDocDown(event) {
          if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false);
        }
        function onKey(event) {
          if (event.key === 'Escape') setOpen(false);
        }
        document.addEventListener('mousedown', onDocDown);
        document.addEventListener('keydown', onKey);
        return function () {
          document.removeEventListener('mousedown', onDocDown);
          document.removeEventListener('keydown', onKey);
        };
      }, [open]);

      function choose(id) {
        writeCity(id);
        weather = null;
        weatherState = 'idle';
        state.city = id;
        setOpen(false);
        paint();
        loadWeather();
      }

      function addCustom() {
        var name = String(fName || '').trim();
        var lat = Number(String(fLat || '').trim());
        var lon = Number(String(fLon || '').trim());
        if (!name || name.length > 10) { setFErr(translate('city.errName')); return; }
        if (!isFinite(lat) || lat < -90 || lat > 90 || !isFinite(lon) || lon < -180 || lon > 180) {
          setFErr(translate('city.errCoords'));
          return;
        }
        var id = 'custom-' + Date.now().toString(36);
        customCities = customCities.concat([{
          id: id, name: name,
          lat: Math.round(lat * 100) / 100,
          lon: Math.round(lon * 100) / 100
        }]);
        saveCustomCities();
        rebuildCities();
        setFormOpen(false);
        setFName(''); setFLat(''); setFLon(''); setFErr('');
        choose(id);
      }

      function removeCustom(id) {
        customCities = customCities.filter(function (c) { return c.id !== id; });
        saveCustomCities();
        rebuildCities();
        if (st.city === id) {
          writeCity('shenzhen');
          weather = null;
          weatherState = 'idle';
        }
        paint();
        notify();
      }

      function field(value, onChange, placeholder) {
        return h('input', {
          type: 'text',
          value: value,
          placeholder: placeholder,
          onChange: function (e) { onChange(e.target.value); },
          style: {
            width: '100%', boxSizing: 'border-box', padding: '4px 6px',
            border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6,
            background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
            font: 'inherit', fontSize: 12, outline: 'none'
          }
        });
      }

      function customForm() {
        var rows = [
          h('div', { key: 'hint', style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', lineHeight: '15px' } }, translate('city.customHint')),
          field(fName, setFName, translate('city.namePh')),
          field(fLat, setFLat, translate('city.latPh')),
          field(fLon, setFLon, translate('city.lonPh'))
        ];
        if (fErr) rows.push(h('div', { key: 'err', style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)', lineHeight: '15px' } }, fErr));
        rows.push(h('div', { key: 'btns', style: { display: 'flex', gap: 4 } }, [
          h('button', {
            key: 'save', type: 'button', onClick: addCustom,
            style: {
              flex: 1, padding: '4px 0', border: '1px solid var(--dsw-alias-brand-primary)',
              borderRadius: 6, background: 'transparent', color: 'var(--dsw-alias-brand-primary)',
              font: 'inherit', fontSize: 12, cursor: 'pointer'
            }
          }, translate('city.save')),
          h('button', {
            key: 'cancel', type: 'button',
            onClick: function () { setFormOpen(false); setFErr(''); },
            style: {
              flex: 1, padding: '4px 0', border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 6, background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
              font: 'inherit', fontSize: 12, cursor: 'pointer'
            }
          }, translate('city.cancel'))
        ]));
        if (customCities.length > 0) {
          rows.push(h('div', {
            key: 'list',
            style: { display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }
          }, customCities.map(function (c) {
            return h('div', {
              key: c.id,
              style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--dsw-alias-label-secondary)' }
            }, [
              h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, c.name + ' ' + c.lat + ', ' + c.lon),
              h('button', {
                type: 'button', onClick: function () { removeCustom(c.id); },
                style: {
                  border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 5, background: 'transparent',
                  color: 'var(--dsw-alias-label-tertiary)', font: 'inherit', fontSize: 11,
                  padding: '1px 5px', cursor: 'pointer'
                }
              }, translate('city.remove'))
            ]);
          })));
        }
        return h('div', { key: 'custom-form', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, rows);
      }

      function cityButton(city) {
        var active = st.city === city.id;
        return h('button', {
          key: city.id,
          type: 'button',
          onClick: function () { choose(city.id); },
          style: {
            padding: '5px 2px',
            border: '1px solid ' + (active ? 'var(--dsw-alias-brand-primary)' : 'transparent'),
            borderRadius: 7,
            background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
            color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
            font: 'inherit',
            fontSize: 12,
            lineHeight: '16px',
            cursor: 'pointer',
            whiteSpace: 'nowrap'
          }
        }, city.name || translate('city.' + city.id));
      }

      function actionButton(id) {
        var active = st.city === id;
        return h('button', {
          key: id,
          type: 'button',
          onClick: function () { choose(id); },
          style: {
            display: 'block',
            width: '100%',
            textAlign: 'left',
            padding: '6px 8px',
            border: '1px solid ' + (active ? 'var(--dsw-alias-brand-primary)' : 'transparent'),
            borderRadius: 7,
            background: 'transparent',
            color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
            font: 'inherit',
            fontSize: 12,
            cursor: 'pointer'
          }
        }, translate('city.' + id));
      }

      var grid = [];
      for (var gi = 0; gi < ALL_CITIES.length; gi++) grid.push(cityButton(ALL_CITIES[gi]));

      var menu = h('div', {
        key: 'menu',
        role: 'menu',
        style: {
          position: 'absolute',
          bottom: 'calc(100% + 8px)',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 40,
          width: 216,
          padding: 6,
          border: '1px solid var(--dsw-alias-border-l1)',
          borderRadius: 12,
          background: 'var(--dsw-alias-bg-overlay)',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.28)',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          maxHeight: 420,
          overflowY: 'auto'
        }
      }, [
        h('div', {
          key: 'grid',
          style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 3 }
        }, grid),
        h('div', {
          key: 'sep',
          style: { height: 1, background: 'var(--dsw-alias-border-l1)', margin: '2px 2px' }
        }),
        actionButton('timeonly'),
        actionButton('plain'),
        h('div', {
          key: 'sep2',
          style: { height: 1, background: 'var(--dsw-alias-border-l1)', margin: '2px 2px' }
        }),
        h('button', {
          key: 'custom-toggle',
          type: 'button',
          onClick: function () { setFormOpen(!formOpen); setFErr(''); },
          style: {
            display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px',
            border: '1px dashed var(--dsw-alias-border-l2)', borderRadius: 7,
            background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
            font: 'inherit', fontSize: 12, cursor: 'pointer'
          }
        }, translate('city.add')),
        formOpen ? customForm() : null
      ]);

      var sunText = '';
      if (st.sunrise !== null && st.sunrise !== undefined && st.sunset !== null && st.sunset !== undefined) {
        sunText = ' \u00b7 ' + translate('chip.sun') + ' ' + fmtClock(st.sunrise) + '/' + fmtClock(st.sunset);
      }

      return h('div', {
        ref: wrapRef,
        style: { position: 'relative', display: 'inline-flex' }
      }, [
        h('style', { key: 'chip-css' }, CHIP_CSS),
        h('button', {
          key: 'chip',
          className: 'dsh-sky-chip',
          type: 'button',
          title: translate('chip.title') + sunText,
          'aria-haspopup': 'menu',
          'aria-expanded': open ? 'true' : 'false',
          onClick: function () { setOpen(!open); },
          style: {
            '--dsh-sky-bg': st.dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.045)',
            '--dsh-sky-border': st.dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.14)',
            '--dsh-sky-hover': st.dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.075)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 22,
            padding: '0 9px 0 7px',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: 999,
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-secondary)',
            font: 'inherit',
            fontSize: 12,
            lineHeight: '20px',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            flex: '0 0 auto'
          }
        }, [
          h('span', {
            key: 'mark',
            'aria-hidden': 'true',
            style: {
              position: 'relative', display: 'inline-flex', alignItems: 'flex-end',
              gap: 1.5, width: 24, height: 12, flex: '0 0 auto',
              boxSizing: 'border-box', borderBottom: '1.5px solid ' + fill
            }
          }, markChildren()),
          h('span', { key: 'status' }, status),
          h('span', {
            key: 'chevron',
            'aria-hidden': 'true',
            style: { fontSize: 9, color: 'var(--dsw-alias-label-tertiary)' }
          }, '\u25be')
        ]),
        open ? menu : null
      ]);
    }

    // ----------------------------------------------------------------- apply
    function apply(ctx) {
      ctxRef = ctx;
      translate = ctx.locale.bind(NS);

      ctx.effect(function () {
        var offDicts = ctx.locale.register(NS, { zh: DICT_ZH, en: DICT_EN });
        return function () { offDicts(); };
      });

      paint();
      loadWeather();

      ctx.effect(function () {
        var stopPaint = ctx.interval(function () { paint(); }, REPAINT_EVERY);
        var stopWeather = ctx.interval(function () { loadWeather(); }, WEATHER_EVERY);
        // Our own layer write emits `theme/change` synchronously; ignore that
        // echo so the write cannot feed itself.
        var offChange = ctx.on('theme/change', function () {
          if (painting) return;
          paint();
        });
        // Re-render the select labels when the user switches language.
        var offLocale = ctx.on('locale/change', function () { notify(); });
        return function () {
          stopPaint();
          stopWeather();
          offChange();
          offLocale();
        };
      });

      ctx.effect(function () {
        return function () {
          disposed = true;
          removeLayer();
        };
      });

      ctx.slots.inject('conversation.composer.dock', function () {
        return ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'sky-tint',
          order: 5
        }, SkyChip);
      });
    }

    return {
      inject: ['theme', 'locale', 'slots', 'timer'],
      apply: apply
    };
  }
});
