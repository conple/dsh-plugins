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
      'city.newyear': '🎆 跨年场景',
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
      'chip.sun': '日出/日落',
      'snow.hint': '按住左右滑动，搓个雪球',
      'snow.throwTip': '点一下丢出去'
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
      'city.newyear': 'New Year scene',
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
      'chip.sun': 'Sunrise/sunset',
      'snow.hint': 'Hold and rub to make a snowball',
      'snow.throwTip': 'Click to throw'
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
      '@keyframes dsh-sky-dustdrift{0%{transform:translateX(0)}100%{transform:translateX(58px)}}' +
      '.dsh-sky-dust{animation:dsh-sky-dustdrift 11s linear infinite}' +
      '@keyframes dsh-sky-motedrift{0%{transform:translateX(0);opacity:0}15%{opacity:.85}80%{opacity:.85}100%{transform:translateX(30px);opacity:0}}' +
      '.dsh-sky-mote{animation:dsh-sky-motedrift 8s linear infinite}' +
      '@keyframes dsh-sky-devilsway{0%,100%{transform:translateX(-1.2px) skewX(-6deg)}50%{transform:translateX(1.2px) skewX(6deg)}}' +
      '.dsh-sky-devil{animation:dsh-sky-devilsway 4.6s ease-in-out infinite;transform-origin:50% 100%}' +
      '@media (prefers-reduced-motion:reduce){.dsh-sky-phobos,.dsh-sky-deimos,.dsh-sky-landmark,.dsh-sky-rain,.dsh-sky-snow,.dsh-sky-star,.dsh-sky-moon,.dsh-sky-gull,.dsh-sky-dust,.dsh-sky-mote,.dsh-sky-devil{animation:none!important}}';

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
        if (stored === 'newyear') return 'newyear';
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

    // ------------------------------------------------------ full-screen dust
    // Only alive while the Mars scene is selected. It is a fixed overlay that
    // never takes pointer events, so the whole UI stays usable underneath.
    var DUST_ROOT_ID = 'dsh-sky-tint-dust';
    var DUST_STYLE_ID = 'dsh-sky-tint-dust-style';
    var dustRoot = null;
    var DUST_CSS =
      '.dsh-dust-root{position:fixed;inset:0;z-index:2147483000;pointer-events:none;overflow:hidden;contain:strict}' +
      '.dsh-dust-root *{pointer-events:none}' +
      '@keyframes dsh-dust-hazepulse{0%,100%{opacity:.55}50%{opacity:1}}' +
      '.dsh-dust-haze{position:absolute;inset:0;animation:dsh-dust-hazepulse 11s ease-in-out infinite;' +
      'background:radial-gradient(120% 85% at 50% 105%, hsla(var(--dsh-dust-h),72%,58%,.20), transparent 70%),' +
      'linear-gradient(180deg, hsla(var(--dsh-dust-h),50%,40%,.10), transparent 45%)}' +
      '@keyframes dsh-dust-band-a{0%{transform:translateX(-100vw)}100%{transform:translateX(200vw)}}' +
      '@keyframes dsh-dust-band-b{0%{transform:translateX(200vw)}100%{transform:translateX(-100vw)}}' +
      '.dsh-dust-band{position:absolute;border-radius:50%;filter:blur(50px);will-change:transform;' +
      'background:radial-gradient(closest-side, hsla(var(--dsh-dust-h),75%,60%,var(--dsh-dust-a,.2)), transparent)}' +
      '@keyframes dsh-dust-mote{0%{transform:translate(0,0);opacity:0}12%{opacity:var(--dsh-dust-o,.5)}78%{opacity:var(--dsh-dust-o,.5)}100%{transform:translate(var(--dsh-dust-dx,25vw),var(--dsh-dust-dy,0vh));opacity:0}}' +
      '.dsh-dust-mote{position:absolute;border-radius:50%;background:hsl(var(--dsh-dust-h) 80% 72%);animation:dsh-dust-mote 14s linear infinite;will-change:transform}' +
      '@media (prefers-reduced-motion:reduce){.dsh-dust-root{display:none!important}}';

    function removeDust() {
      if (dustRoot && dustRoot.parentNode) dustRoot.parentNode.removeChild(dustRoot);
      dustRoot = null;
      if (typeof document === 'undefined') return;
      var styleEl = document.getElementById(DUST_STYLE_ID);
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    }

    function buildDust() {
      if (typeof document === 'undefined' || !document.head || !document.body) return;
      var doc = document;
      var styleEl = doc.getElementById(DUST_STYLE_ID);
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = DUST_STYLE_ID;
        styleEl.textContent = DUST_CSS;
        doc.head.appendChild(styleEl);
      }
      dustRoot = doc.createElement('div');
      dustRoot.id = DUST_ROOT_ID;
      dustRoot.className = 'dsh-dust-root';
      dustRoot.setAttribute('aria-hidden', 'true');
      var haze = doc.createElement('div');
      haze.className = 'dsh-dust-haze';
      dustRoot.appendChild(haze);
      var bands = [
        { top: '-14vh', left: '-40vw', w: '80vw', h: '60vh', a: 0.30, dur: '42s', delay: '-8s', dir: 'a' },
        { top: '25vh', left: '-45vw', w: '90vw', h: '55vh', a: 0.20, dur: '60s', delay: '-24s', dir: 'b' },
        { top: '58vh', left: '-35vw', w: '75vw', h: '50vh', a: 0.26, dur: '48s', delay: '-36s', dir: 'a' }
      ];
      for (var bi = 0; bi < bands.length; bi++) {
        var b = bands[bi];
        var band = doc.createElement('div');
        band.className = 'dsh-dust-band';
        band.style.top = b.top; band.style.left = b.left;
        band.style.width = b.w; band.style.height = b.h;
        band.style.setProperty('--dsh-dust-a', String(b.a));
        band.style.animation = 'dsh-dust-band-' + b.dir + ' ' + b.dur + ' linear infinite';
        band.style.animationDelay = b.delay;
        dustRoot.appendChild(band);
      }
      for (var mi = 0; mi < 24; mi++) {
        var mote = doc.createElement('span');
        mote.className = 'dsh-dust-mote';
        var size = (1 + Math.random() * 2.4).toFixed(1);
        mote.style.left = ((Math.random() * 100) - 4).toFixed(1) + 'vw';
        mote.style.top = (Math.random() * 100).toFixed(1) + 'vh';
        mote.style.width = size + 'px';
        mote.style.height = size + 'px';
        mote.style.setProperty('--dsh-dust-dx', (14 + Math.random() * 36).toFixed(0) + 'vw');
        mote.style.setProperty('--dsh-dust-dy', ((Math.random() * 14) - 7).toFixed(0) + 'vh');
        mote.style.setProperty('--dsh-dust-o', (0.25 + Math.random() * 0.4).toFixed(2));
        mote.style.animationDuration = (10 + Math.random() * 22).toFixed(1) + 's';
        mote.style.animationDelay = (-Math.random() * 24).toFixed(1) + 's';
        dustRoot.appendChild(mote);
      }
      doc.body.appendChild(dustRoot);
    }

    /** Show the full-screen dust only while the Mars scene is selected. */
    function syncDust() {
      var want = !disposed && state.offworld;
      if (!want) { removeDust(); return; }
      if (typeof document === 'undefined') return;
      try {
        if (!dustRoot || !dustRoot.parentNode) buildDust();
        if (!dustRoot) return;
        dustRoot.style.setProperty('--dsh-dust-h', String(Math.round(state.hue)));
      } catch (err) {
        console.warn('[sky-tint] dust layer unavailable:', err && err.message ? err.message : err);
      }
    }

    // ------------------------------------------------------ full-screen snow
    // Earth side: falling snow across the viewport, plus a little snow cap on
    // the composer card ([data-composer-card]). Both live only while a
    // non-Mars tint is active, and nothing here takes pointer events.
    var SNOW_ROOT_ID = 'dsh-sky-tint-snow';
    var SNOW_STYLE_ID = 'dsh-sky-tint-snow-style';
    var snowRoot = null;
    var snowObserver = null;
    var snowTidyTimer = null;
    var SNOW_CSS =
      '.dsh-snow-root{position:fixed;inset:0;z-index:2147483000;pointer-events:none;overflow:hidden;contain:strict}' +
      '.dsh-snow-root *{pointer-events:none}' +
      '.dsh-snow-haze{position:absolute;inset:0;background:linear-gradient(180deg, rgba(235,244,255,.06), transparent 35%, rgba(235,244,255,.05))}' +
      '@keyframes dsh-snow-fall{0%{transform:translate(0,-6vh);opacity:0}7%{opacity:var(--dsh-snow-o,.85)}88%{opacity:var(--dsh-snow-o,.85)}100%{transform:translate(var(--dsh-snow-drift,3vw),106vh);opacity:0}}' +
      '.dsh-snow-flake{position:absolute;top:0;border-radius:50%;background:#fff;box-shadow:0 0 4px rgba(255,255,255,.55);animation:dsh-snow-fall 14s linear infinite;will-change:transform}' +
      '.dsh-snowcap{position:absolute;left:0;right:0;top:0;height:22px;pointer-events:auto;cursor:grab;z-index:20;overflow:hidden;border-top-left-radius:var(--dsw-radius-panel,28px);border-top-right-radius:var(--dsw-radius-panel,28px)}' +
      '.dsh-snowcap *{pointer-events:none}' +
      '.dsh-snowcap-band{position:absolute;left:0;right:0;top:0;height:5px;background:linear-gradient(180deg,#fff 0%,rgba(240,247,255,.95) 60%,rgba(226,238,252,.9) 100%);box-shadow:0 1px 2px rgba(60,90,130,.22)}' +
      '.dsh-snowcap-blob{position:absolute;border-radius:50% 50% 42% 42% / 68% 68% 32% 32%;background:linear-gradient(180deg, rgba(255,255,255,.99) 0%, rgba(241,248,255,.96) 55%, rgba(226,238,252,.92) 100%);box-shadow:0 1px 2px rgba(60,90,130,.2), inset 0 1px 0 rgba(255,255,255,.9);transition:opacity .22s linear}' +
      '.dsh-snowcap-drip{position:absolute;border-radius:0 0 50% 50% / 0 0 85% 85%;background:linear-gradient(180deg, rgba(255,255,255,.97), rgba(232,243,255,.72));box-shadow:0 1px 2px rgba(60,90,130,.16)}' +
      '.dsh-snowcap-band,.dsh-snowcap-blob,.dsh-snowcap-drip{transform-origin:top center;transform:scaleY(var(--dsh-snow-scale,1))}' +
      '.dsh-snowball{position:fixed;border-radius:50%;pointer-events:none;background:radial-gradient(circle at 34% 30%, #fff 0%, #f3f9ff 46%, #cfe2f5 100%);box-shadow:0 2px 6px rgba(40,70,110,.35), inset -2px -3px 5px rgba(160,190,220,.5);transform:translate(-50%,-50%);transition:width .06s linear,height .06s linear;display:none;will-change:left,top,width,height}' +
      '.dsh-snowtip{position:fixed;pointer-events:none;white-space:nowrap;font:12px/16px system-ui,sans-serif;color:#fff;background:rgba(25,36,50,.82);padding:2px 7px;border-radius:6px;box-shadow:0 2px 6px rgba(0,0,0,.25);display:none}' +
      '@keyframes dsh-snow-crumb{0%{transform:translate(-50%,-50%) scale(1);opacity:.95}100%{transform:translate(calc(-50% + var(--dx,0px)), calc(-50% + var(--dy,0px))) scale(.3);opacity:0}}' +
      '.dsh-snow-crumb{position:fixed;border-radius:50%;background:#fff;box-shadow:0 0 3px rgba(255,255,255,.7);animation:dsh-snow-crumb .5s ease-out forwards;pointer-events:none}' +
      '.dsh-snowtop{position:absolute;left:0;right:0;top:0;height:0;pointer-events:none;z-index:21}' +
      '.dsh-snowtop-blob{position:absolute;bottom:0;border-radius:50% 50% 24% 24% / 72% 72% 28% 28%;background:linear-gradient(180deg, rgba(255,255,255,.99) 0%, rgba(242,249,255,.97) 55%, rgba(224,238,252,.96) 100%);box-shadow:0 -1px 2px rgba(60,90,130,.18), inset 0 1px 0 rgba(255,255,255,.9);pointer-events:auto;cursor:grab;transition:opacity .2s linear}' +
      '@media (prefers-reduced-motion:reduce){.dsh-snow-flake,.dsh-snow-crumb{animation:none!important;display:none}}';

    function snowCapPresent(card) {
      for (var i = 0; i < card.children.length; i++) {
        if (card.children[i].className === 'dsh-snowcap') return true;
      }
      return false;
    }

    function snowTopPresent(card) {
      for (var i = 0; i < card.children.length; i++) {
        if (card.children[i].className === 'dsh-snowtop') return true;
      }
      return false;
    }

    function ensureSnowCaps() {
      if (typeof document === 'undefined') return;
      var cards = document.querySelectorAll('[data-composer-card]');
      for (var i = 0; i < cards.length; i++) {
        var card = cards[i];
        if (!snowCapPresent(card)) {
          var cap = document.createElement('div');
          cap.className = 'dsh-snowcap';
          cap.setAttribute('aria-hidden', 'true');
          var band = document.createElement('span');
          band.className = 'dsh-snowcap-band';
          cap.appendChild(band);
          var blobs = SNOW_BLOBS;
          for (var bi = 0; bi < blobs.length; bi++) {
            var b = blobs[bi];
            var el = document.createElement('span');
            el.className = 'dsh-snowcap-blob';
            el.setAttribute('data-bi', String(bi));
            el.style.left = b[0] + '%';
            el.style.width = b[1] + '%';
            el.style.height = b[2] + 'px';
            el.style.top = '0px';
            cap.appendChild(el);
          }
          var drips = [[11.5,4,8],[30.2,3.5,10],[58.5,4,7],[80.4,3.5,9]];
          for (var di = 0; di < drips.length; di++) {
            var dr = drips[di];
            var dp = document.createElement('span');
            dp.className = 'dsh-snowcap-drip';
            dp.style.left = dr[0] + '%';
            dp.style.width = dr[1] + 'px';
            dp.style.height = dr[2] + 'px';
            dp.style.top = '5px';
            cap.appendChild(dp);
          }
          card.appendChild(cap);
          cap.title = translate('snow.hint');
        cap.addEventListener('pointerdown', onSnowCapDown);
        cap.addEventListener('pointermove', onSnowCapHover);
        cap.addEventListener('pointerleave', onSnowCapLeave);
        }
        // A second layer that sits ABOVE the card's top edge: only the extra
        // snow (density > 1, idle piling) grows here as little domes.
        if (!snowTopPresent(card)) {
          var top = document.createElement('div');
          top.className = 'dsh-snowtop';
          top.setAttribute('aria-hidden', 'true');
          for (var ti = 1; ti < SNOW_BLOBS.length - 2; ti++) {
            var tb = document.createElement('span');
            tb.className = 'dsh-snowtop-blob';
            tb.setAttribute('data-tbi', String(ti));
            tb.style.left = SNOW_BLOBS[ti][0] + '%';
            tb.style.width = SNOW_BLOBS[ti][1] + '%';
            tb.style.height = '0px';
            top.appendChild(tb);
          }
          card.appendChild(top);
          top.addEventListener('pointerdown', onSnowCapDown);
          top.addEventListener('pointermove', onSnowCapHover);
          top.addEventListener('pointerleave', onSnowCapLeave);
        }
      }
      applySnowDensity();
    }

    function scheduleSnowCaps() {
      if (snowTidyTimer !== null) return;
      snowTidyTimer = setTimeout(function () { snowTidyTimer = null; ensureSnowCaps(); }, 250);
    }

    function buildSnow() {
      if (typeof document === 'undefined' || !document.head || !document.body) return;
      var doc = document;
      var styleEl = doc.getElementById(SNOW_STYLE_ID);
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = SNOW_STYLE_ID;
        styleEl.textContent = SNOW_CSS;
        doc.head.appendChild(styleEl);
      }
      snowRoot = doc.createElement('div');
      snowRoot.id = SNOW_ROOT_ID;
      snowRoot.className = 'dsh-snow-root';
      snowRoot.setAttribute('aria-hidden', 'true');
      var haze = doc.createElement('div');
      haze.className = 'dsh-snow-haze';
      snowRoot.appendChild(haze);
      for (var i = 0; i < 64; i++) {
        var flake = doc.createElement('span');
        flake.className = 'dsh-snow-flake';
        var big = i >= 42;
        var size = big ? (3 + Math.random() * 3.2) : (1.4 + Math.random() * 1.8);
        flake.style.left = ((Math.random() * 104) - 2).toFixed(1) + 'vw';
        flake.style.width = size.toFixed(1) + 'px';
        flake.style.height = size.toFixed(1) + 'px';
        flake.style.setProperty('--dsh-snow-o', (big ? (0.55 + Math.random() * 0.35) : (0.4 + Math.random() * 0.4)).toFixed(2));
        flake.style.setProperty('--dsh-snow-drift', ((Math.random() * 9) - 3).toFixed(1) + 'vw');
        flake.style.animationDuration = (big ? (7 + Math.random() * 8) : (11 + Math.random() * 14)).toFixed(1) + 's';
        flake.style.animationDelay = (-Math.random() * 25).toFixed(1) + 's';
        snowRoot.appendChild(flake);
      }
      doc.body.appendChild(snowRoot);
    }

    function removeSnow() {
      stopSnowRefill();
      for (var sdi2 = 0; sdi2 < snowDensity.length; sdi2++) {
        snowDensity[sdi2] = 1;
        snowVisible[sdi2] = true;
        snowTopShown[sdi2] = false;
      }
      clearSnowPlay();
      if (snowObserver) { try { snowObserver.disconnect(); } catch (err) { /* ignore */ } snowObserver = null; }
      if (snowTidyTimer !== null) { clearTimeout(snowTidyTimer); snowTidyTimer = null; }
      if (snowRoot && snowRoot.parentNode) snowRoot.parentNode.removeChild(snowRoot);
      snowRoot = null;
      if (typeof document === 'undefined') return;
      var styleEl = document.getElementById(SNOW_STYLE_ID);
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
      var caps = document.querySelectorAll('.dsh-snowcap,.dsh-snowtop');
      for (var i = 0; i < caps.length; i++) {
        if (caps[i].parentNode) caps[i].parentNode.removeChild(caps[i]);
      }
    }

    /** Snow is active for every tinted scene except Mars. */
    function syncSnow() {
      var want = !disposed && !state.offworld && state.city !== 'plain';
      if (!want) { removeSnow(); return; }
      if (typeof document === 'undefined' || !document.body) return;
      try {
        if (!snowRoot || !snowRoot.parentNode) buildSnow();
        ensureSnowCaps();
        startSnowRefill();
        if (typeof MutationObserver !== 'undefined' && !snowObserver) {
          snowObserver = new MutationObserver(scheduleSnowCaps);
          snowObserver.observe(document.body, { childList: true, subtree: true });
        }
      } catch (err) {
        console.warn('[sky-tint] snow layer unavailable:', err && err.message ? err.message : err);
      }
    }

    // Snow amount per lump: a snowball takes snow from the lumps where it was
    // rubbed (not the whole cap) and those lumps slowly grow back on their own.
    var SNOW_BLOBS = [[0,8,8],[6,11,11],[14,7,7],[18,10,10],[27,8,8],[33,12,12],[42,7,7],[47,11,10],[56,8,8],[62,12,12],[72,7,7],[77,10,10],[85,9,8],[91,8,8],[94,5,6]];
    var snowDensity = [];
    for (var sdi = 0; sdi < SNOW_BLOBS.length; sdi++) snowDensity.push(1);
    var snowVisible = [];
    var snowTopShown = [];
    for (var svi = 0; svi < SNOW_BLOBS.length; svi++) { snowVisible.push(true); snowTopShown.push(false); }
    var SNOW_REFILL_MS = 16000;
    var SNOW_BALL_COST = 0.4;
    var SNOW_MIN_DENSITY = 0.05;

    function snowBlobScale(level) {
      return 0.1 + 0.9 * level;
    }

    function applySnowDensity() {
      if (typeof document === 'undefined') return;
      var blobs = document.querySelectorAll('.dsh-snowcap-blob');
      for (var i = 0; i < blobs.length; i++) {
        var bi = Number(blobs[i].getAttribute('data-bi'));
        if (!(bi >= 0 && bi < snowDensity.length)) continue;
        var lvl = snowDensity[bi];
        var sc = snowBlobScale(lvl).toFixed(5);
        if (blobs[i].getAttribute('data-sc') !== sc) {
          blobs[i].setAttribute('data-sc', sc);
          blobs[i].style.transform = 'scaleY(' + sc + ')';
        }
        // Below the melt level a lump would only be a ~1px sub-pixel sliver,
        // which shimmers while scaling. Treat it as melted instead. Hide at
        // <0.24 but only show again at >=0.3 (hysteresis), so a value hovering
        // at the boundary cannot toggle the lump every tick.
        var vis = snowVisible[bi] !== false;
        if (vis) { if (lvl < SNOW_MELT_LEVEL - 0.06) vis = false; }
        else if (lvl >= SNOW_MELT_LEVEL) vis = true;
        snowVisible[bi] = vis;
        var hid = vis ? '0' : '1';
        if (blobs[i].getAttribute('data-hid') !== hid) {
          blobs[i].setAttribute('data-hid', hid);
          blobs[i].style.opacity = hid === '1' ? '0' : '1';
        }
      }
      var tops = document.querySelectorAll('.dsh-snowtop-blob');
      for (var t = 0; t < tops.length; t++) {
        var ti = Number(tops[t].getAttribute('data-tbi'));
        if (!(ti >= 0 && ti < snowDensity.length)) continue;
        var extra = Math.max(0, snowDensity[ti] - 1) / (SNOW_MAX_DENSITY - 1);
        var e10 = extra * 10;
        var showTop = snowTopShown[ti] === true;
        if (showTop) { if (e10 < 0.45) showTop = false; }
        else if (e10 >= 0.8) showTop = true;
        snowTopShown[ti] = showTop;
        var hv = showTop ? e10.toFixed(3) + 'px' : '0px';
        var ov = showTop ? '1' : '0';
        if (tops[t].getAttribute('data-h') !== hv) {
          tops[t].setAttribute('data-h', hv);
          tops[t].style.height = hv;
        }
        if (tops[t].getAttribute('data-o') !== ov) {
          tops[t].setAttribute('data-o', ov);
          tops[t].style.opacity = ov;
        }
      }
    }

    var snowRaf = 0;
    var snowLastTick = 0;

    function stopSnowRefill() {
      if (snowRaf && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(snowRaf); } catch (err) { /* ignore */ }
      }
      snowRaf = 0;
      snowLastTick = 0;
    }

    var SNOW_IDLE_GROW_MS = 60000; // idle time to add one full unit of extra snow
    var SNOW_MAX_DENSITY = 1.7;
    var SNOW_MELT_LEVEL = 0.3;

    function snowTick(now) {
      snowRaf = 0;
      if (!snowLastTick) snowLastTick = now;
      var dt = Math.min(500, now - snowLastTick);
      snowLastTick = now;
      var allBaseline = true;
      for (var i = 0; i < snowDensity.length; i++) {
        if (snowDensity[i] < 1) {
          snowDensity[i] = Math.min(1, snowDensity[i] + dt / SNOW_REFILL_MS);
        }
        if (snowDensity[i] < 1) allBaseline = false;
      }
      var allMax = allBaseline;
      if (allBaseline) {
        // Left alone long enough, the snow starts to pile up past normal.
        for (var k = 0; k < snowDensity.length; k++) {
          if (snowDensity[k] < SNOW_MAX_DENSITY) {
            snowDensity[k] = Math.min(SNOW_MAX_DENSITY, snowDensity[k] + dt / SNOW_IDLE_GROW_MS);
          }
          if (snowDensity[k] < SNOW_MAX_DENSITY) allMax = false;
        }
      }
      applySnowDensity();
      if (allMax) { stopSnowRefill(); return; }
      snowRaf = window.requestAnimationFrame(snowTick);
    }

    function startSnowRefill() {
      if (snowRaf) return;
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
      snowLastTick = 0;
      snowRaf = window.requestAnimationFrame(snowTick);
    }

    /**
     * Take snow from the lumps under `ratio` (0..1 across the cap). Lumps
     * whose span overlaps the pointer are hit; in a gap the nearest lump is.
     */
    function snowConsumeAt(ratio, amount) {
      var hitAny = false;
      for (var i = 0; i < SNOW_BLOBS.length; i++) {
        var b = SNOW_BLOBS[i];
        var l = b[0] / 100;
        var r = (b[0] + b[1]) / 100;
        if (ratio >= l - 0.035 && ratio <= r + 0.035) {
          snowDensity[i] = Math.max(SNOW_MIN_DENSITY, snowDensity[i] - amount);
          hitAny = true;
        }
      }
      if (!hitAny) {
        var best = 0;
        var bestD = 1e9;
        for (var k = 0; k < SNOW_BLOBS.length; k++) {
          var c = (SNOW_BLOBS[k][0] + SNOW_BLOBS[k][1] / 2) / 100;
          var dd = Math.abs(c - ratio);
          if (dd < bestD) { bestD = dd; best = k; }
        }
        snowDensity[best] = Math.max(SNOW_MIN_DENSITY, snowDensity[best] - amount);
      }
      applySnowDensity();
      startSnowRefill();
    }

    // ------------------------------------------------------- snowball play
    // Hold the left button on the snow cap and rub: a snowball grows under
    // the pointer. Once full it stays in hand and follows the pointer; the
    // next click throws it there, where it bursts into crumbs.
    var SNOW_RUB_DISTANCE = 170;
    var snowPlay = null;
    var snowBallEl = null;
    var snowTipEl = null;

    function snowPlayBall() {
      if (!snowRoot) return null;
      if (!snowBallEl) {
        snowBallEl = document.createElement('div');
        snowBallEl.className = 'dsh-snowball';
        snowBallEl.setAttribute('aria-hidden', 'true');
        snowRoot.appendChild(snowBallEl);
        snowTipEl = document.createElement('div');
        snowTipEl.className = 'dsh-snowtip';
        snowTipEl.setAttribute('aria-hidden', 'true');
        snowRoot.appendChild(snowTipEl);
      }
      return snowBallEl;
    }

    function snowSetBall(x, y, size) {
      if (!snowBallEl) return;
      snowBallEl.style.display = 'block';
      snowBallEl.style.left = x + 'px';
      snowBallEl.style.top = y + 'px';
      snowBallEl.style.width = size + 'px';
      snowBallEl.style.height = size + 'px';
    }

    function snowTipShow(text, x, y) {
      if (!snowTipEl) return;
      snowTipEl.textContent = text;
      snowTipEl.style.display = 'block';
      snowTipEl.style.left = (x + 14) + 'px';
      snowTipEl.style.top = (y + 14) + 'px';
    }

    function snowSplash(x, y) {
      if (!snowRoot || typeof document === 'undefined') return;
      for (var i = 0; i < 9; i++) {
        var c = document.createElement('span');
        c.className = 'dsh-snow-crumb';
        var ang = (Math.PI * 2 * i) / 9 + Math.random() * 0.8;
        var far = 14 + Math.random() * 26;
        var sz = (3 + Math.random() * 4).toFixed(1);
        c.style.left = x + 'px';
        c.style.top = y + 'px';
        c.style.width = sz + 'px';
        c.style.height = sz + 'px';
        c.style.setProperty('--dx', (Math.cos(ang) * far).toFixed(1) + 'px');
        c.style.setProperty('--dy', (Math.sin(ang) * far).toFixed(1) + 'px');
        snowRoot.appendChild(c);
        (function (node) {
          setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 520);
        })(c);
      }
    }

    // Brushing: moving the pointer over the snow cap (no button needed)
    // pushes away any snow piled above the normal amount.
    var lastSnowBrush = 0;
    var lastSnowCrumb = 0;
    var lastSnowBrushX = -1e9;
    var lastSnowBrushY = -1e9;

    function onSnowCapLeave() {
      lastSnowBrushX = -1e9;
      lastSnowBrushY = -1e9;
    }

    function snowBrushCrumbs(x, y) {
      if (!snowRoot || typeof document === 'undefined') return;
      for (var i = 0; i < 1; i++) {
        var c = document.createElement('span');
        c.className = 'dsh-snow-crumb';
        var sz = (2.5 + Math.random() * 2.5).toFixed(1);
        c.style.left = (x + (Math.random() * 18 - 9)) + 'px';
        c.style.top = (y + 3) + 'px';
        c.style.width = sz + 'px';
        c.style.height = sz + 'px';
        c.style.setProperty('--dx', (Math.random() * 26 - 13).toFixed(1) + 'px');
        c.style.setProperty('--dy', (22 + Math.random() * 26).toFixed(1) + 'px');
        snowRoot.appendChild(c);
        (function (node) {
          setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 520);
        })(c);
      }
    }

    function snowBrushAt(ratio, x, y, amount) {
      var removedAny = false;
      for (var i = 0; i < SNOW_BLOBS.length; i++) {
        var b = SNOW_BLOBS[i];
        var l = b[0] / 100;
        var r = (b[0] + b[1]) / 100;
        if (ratio >= l - 0.03 && ratio <= r + 0.03 && snowDensity[i] > 1) {
          snowDensity[i] = Math.max(1, snowDensity[i] - amount);
          removedAny = true;
        }
      }
      if (removedAny) {
        applySnowDensity();
        startSnowRefill();
        var cnow = Date.now();
        if (cnow - lastSnowCrumb >= 100) {
          lastSnowCrumb = cnow;
          snowBrushCrumbs(x, y);
        }
      }
      return removedAny;
    }

    function onSnowCapHover(evt) {
      if (snowPlay) return;
      // Only real pointer motion melts snow. Chrome may dispatch pointermove
      // when content under a still cursor changes (our domes growing), and
      // that fed back into brushing -> shrink -> regrow -> flicker.
      var mdx = evt.clientX - lastSnowBrushX;
      var mdy = evt.clientY - lastSnowBrushY;
      if (mdx * mdx + mdy * mdy < 0.36) return;
      lastSnowBrushX = evt.clientX;
      lastSnowBrushY = evt.clientY;
      var now = Date.now();
      var dt = now - lastSnowBrush;
      lastSnowBrush = now;
      if (dt <= 0) dt = 1;
      if (dt > 90) dt = 90;
      // Each pointer event melts only its own slice of time (~0.07 per 45ms),
      // so the snow erodes smoothly instead of in 45ms stair steps.
      var amount = Math.min(0.035, 0.07 * dt / 45);
      var cap = evt.currentTarget;
      var rect = cap && cap.getBoundingClientRect ? cap.getBoundingClientRect() : null;
      if (!rect || !rect.width) return;
      snowBrushAt((evt.clientX - rect.left) / rect.width, evt.clientX, evt.clientY, amount);
    }

    function clearSnowPlay() {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pointermove', snowPlayMove);
        window.removeEventListener('pointerup', snowPlayUp);
        window.removeEventListener('pointerdown', snowPlayThrow, true);
        window.removeEventListener('pointercancel', snowPlayCancel);
        window.removeEventListener('keydown', snowPlayKey);
      }
      if (snowPlay && snowPlay.raf && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(snowPlay.raf); } catch (err) { /* ignore */ }
      }
      if (snowBallEl && snowBallEl.parentNode) snowBallEl.parentNode.removeChild(snowBallEl);
      if (snowTipEl && snowTipEl.parentNode) snowTipEl.parentNode.removeChild(snowTipEl);
      snowBallEl = null;
      snowTipEl = null;
      snowPlay = null;
    }

    function onSnowCapDown(evt) {
      if (evt.button !== undefined && evt.button !== 0) return;
      if (!snowRoot || snowPlay) return;
      if (!snowPlayBall()) return;
      evt.preventDefault();
      snowPlay = { phase: 'rub', x: evt.clientX, y: evt.clientY, moved: 0, cap: evt.currentTarget };
      snowSetBall(evt.clientX, evt.clientY, 12);
      window.addEventListener('pointermove', snowPlayMove);
      window.addEventListener('pointerup', snowPlayUp);
      window.addEventListener('pointercancel', snowPlayCancel);
      window.addEventListener('keydown', snowPlayKey);
    }

    function snowPlayMove(evt) {
      if (!snowPlay || !snowBallEl) return;
      var dx = evt.clientX - snowPlay.x;
      var dy = evt.clientY - snowPlay.y;
      snowPlay.x = evt.clientX;
      snowPlay.y = evt.clientY;
      if (snowPlay.phase === 'rub') {
        snowPlay.moved += Math.sqrt(dx * dx + dy * dy);
        var p = Math.min(1, snowPlay.moved / SNOW_RUB_DISTANCE);
        snowSetBall(evt.clientX, evt.clientY, Math.round(12 + 22 * p));
        if (p >= 1) {
          snowPlay.phase = 'held';
          var spot = 0.5;
          try {
            var capRect = snowPlay.cap && snowPlay.cap.getBoundingClientRect ? snowPlay.cap.getBoundingClientRect() : null;
            if (capRect && capRect.width) spot = (evt.clientX - capRect.left) / capRect.width;
          } catch (err) { spot = 0.5; }
          snowConsumeAt(spot, SNOW_BALL_COST);
          snowTipShow(translate('snow.throwTip'), evt.clientX, evt.clientY);
        }
      } else if (snowPlay.phase === 'held') {
        snowBallEl.style.left = evt.clientX + 'px';
        snowBallEl.style.top = evt.clientY + 'px';
        if (snowTipEl && snowTipEl.style.display === 'block') {
          snowTipEl.style.left = (evt.clientX + 14) + 'px';
          snowTipEl.style.top = (evt.clientY + 14) + 'px';
        }
      }
    }

    function snowPlayUp() {
      if (!snowPlay) return;
      if (snowPlay.phase === 'held') {
        // Ball stays in hand: wait for the next click to throw it.
        window.addEventListener('pointerdown', snowPlayThrow, true);
        return;
      }
      clearSnowPlay();
    }

    function snowPlayCancel() { clearSnowPlay(); }

    function snowPlayKey(evt) {
      if (evt.key === 'Escape') clearSnowPlay();
    }

    function snowPlayThrow(evt) {
      if (!snowPlay || snowPlay.phase !== 'held' || !snowBallEl) return;
      evt.preventDefault();
      evt.stopPropagation();
      var sx = parseFloat(snowBallEl.style.left) || snowPlay.x;
      var sy = parseFloat(snowBallEl.style.top) || snowPlay.y;
      var tx = evt.clientX;
      var ty = evt.clientY;
      var dx = tx - sx;
      var dy = ty - sy;
      var dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 24) { tx = sx; ty = sy - 140; dx = 0; dy = -140; dist = 140; }
      window.removeEventListener('pointermove', snowPlayMove);
      window.removeEventListener('pointerup', snowPlayUp);
      window.removeEventListener('pointerdown', snowPlayThrow, true);
      window.removeEventListener('pointercancel', snowPlayCancel);
      window.removeEventListener('keydown', snowPlayKey);
      if (snowTipEl) snowTipEl.style.display = 'none';
      snowPlay.phase = 'flying';
      snowPlay.x = tx;
      snowPlay.y = ty;
      var dur = Math.max(220, Math.min(620, dist * 0.9 + 90));
      var lift = Math.min(140, 30 + dist * 0.22);
      var t0 = null;
      var raf = window.requestAnimationFrame || function (fn) { return setTimeout(function () { fn(Date.now()); }, 16); };
      var step = function (now) {
        if (!snowPlay || snowPlay.phase !== 'flying') return;
        if (t0 === null) t0 = now;
        var t = Math.min(1, (now - t0) / dur);
        snowBallEl.style.left = (sx + dx * t) + 'px';
        snowBallEl.style.top = (sy + dy * t - lift * 4 * t * (1 - t)) + 'px';
        var size = 34 - 12 * t;
        snowBallEl.style.width = size + 'px';
        snowBallEl.style.height = size + 'px';
        if (t >= 1) {
          snowSplash(tx, ty);
          clearSnowPlay();
          return;
        }
        snowPlay.raf = raf(step);
      };
      snowPlay.raf = raf(step);
    }

    // ---------------------------------------------------------- new year scene
    // A festive night for Dec 31: full-screen canvas fireworks, a countdown
    // badge at the top, and a celebration when the clock crosses into Jan 1.
    var NY_ROOT_ID = 'dsh-sky-tint-newyear';
    var NY_STYLE_ID = 'dsh-sky-tint-newyear-style';
    var NY_HUES = [0, 14, 42, 52, 320, 290, 195, 160, 46, 28];
    var NY_CSS =
      '.dsh-ny-root{position:fixed;inset:0;z-index:2147483001;pointer-events:none;overflow:hidden}' +
      '.dsh-ny-canvas{position:absolute;inset:0;width:100%;height:100%;display:block}' +
      '.dsh-ny-badge{position:fixed;top:9px;left:50%;transform:translateX(-50%);padding:4px 14px;border-radius:999px;background:rgba(22,16,46,.6);border:1px solid rgba(255,255,255,.18);color:#fff;font:600 13px/1.5 system-ui,"Segoe UI",sans-serif;letter-spacing:.06em;box-shadow:0 4px 18px rgba(0,0,0,.25);white-space:nowrap}' +
      '.dsh-ny-badge.is-ny{background:rgba(120,32,24,.72);border-color:rgba(255,214,120,.6);color:#ffe9a8;font-size:15px}';
    var nyRoot = null;
    var nyCanvas = null;
    var nyCtx = null;
    var nyBadge = null;
    var nyW = 0;
    var nyH = 0;
    var nyRaf = 0;
    var nyTimer = null;
    var nyParticles = [];
    var nyRockets = [];
    var nyLast = 0;
    var nyNext = 0;
    var nyCelebrated = false;

    function nyResize() {
      if (!nyCanvas) return;
      var w = (typeof window !== 'undefined' && window.innerWidth) || 1024;
      var h = (typeof window !== 'undefined' && window.innerHeight) || 768;
      // Keep the fireworks canvas at CSS-pixel resolution: it is soft glow, so
      // 1x looks the same and is much cheaper to clear/composite every frame.
      var dpr = 1;
      nyW = w;
      nyH = h;
      nyCanvas.width = Math.round(w * dpr);
      nyCanvas.height = Math.round(h * dpr);
      if (nyCtx && nyCtx.setTransform) nyCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function nyOnResize() { nyResize(); }

    function nyBurst(x, y, count, power) {
      var hue = NY_HUES[Math.floor(Math.random() * NY_HUES.length)];
      for (var i = 0; i < count; i++) {
        var ang = Math.random() * Math.PI * 2;
        var sp = (0.04 + Math.random() * 0.1) * power;
        nyParticles.push({
          x: x, y: y, px: x, py: y,
          vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
          life: 0, ttl: 650 + Math.random() * 600,
          hue: hue + (Math.random() * 36 - 18),
          size: 0.7 + Math.random() * 1.5
        });
      }
    }

    function nyLaunch() {
      var x = nyW * (0.12 + Math.random() * 0.76);
      var targetY = nyH * (0.1 + Math.random() * 0.34);
      nyRockets.push({
        x: x, y: nyH + 12, targetY: targetY,
        vx: (Math.random() - 0.5) * 0.03,
        vy: -(0.24 + Math.random() * 0.18),
        hue: NY_HUES[Math.floor(Math.random() * NY_HUES.length)]
      });
    }

    function nyFrame(now) {
      nyRaf = 0;
      if (!nyCtx || !nyCanvas) return;
      // ~30 fps is plenty for fireworks and leaves the compositor room for
      // the CSS snow animations (60 fps full-canvas redraws made them stutter).
      if (nyLast && now - nyLast < 30) {
        nyRaf = window.requestAnimationFrame(nyFrame);
        return;
      }
      if (!nyLast) nyLast = now;
      var dt = Math.min(50, now - nyLast);
      nyLast = now;
      var ctx = nyCtx;
      ctx.clearRect(0, 0, nyW, nyH);
      if (now >= nyNext) {
        nyNext = now + 700 + Math.random() * 900;
        nyLaunch();
      }
      var i;
      for (i = nyRockets.length - 1; i >= 0; i--) {
        var r = nyRockets[i];
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = 'hsl(' + r.hue + ', 100%, 74%)';
        ctx.beginPath();
        ctx.arc(r.x, r.y, 1.6, 0, Math.PI * 2);
        ctx.fill();
        if (r.y <= r.targetY) {
          nyRockets.splice(i, 1);
          nyBurst(r.x, r.y, 34 + Math.floor(Math.random() * 22), 1.8 + Math.random() * 0.9);
        }
      }
      var alive = [];
      for (i = 0; i < nyParticles.length; i++) {
        var p = nyParticles[i];
        p.life += dt;
        if (p.life >= p.ttl) continue;
        p.px = p.x;
        p.py = p.y;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 0.00018 * dt;
        p.vx *= 0.996;
        p.vy *= 0.996;
        var k = 1 - p.life / p.ttl;
        ctx.globalAlpha = Math.max(0, k);
        ctx.strokeStyle = 'hsl(' + p.hue + ', 100%, 68%)';
        ctx.lineWidth = p.size;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        alive.push(p);
      }
      nyParticles = alive;
      ctx.globalAlpha = 1;
      nyRaf = window.requestAnimationFrame(nyFrame);
    }

    function nyUpdateBadge() {
      if (!nyBadge) return;
      var now = new Date();
      if (now.getMonth() === 0 && now.getDate() === 1) {
        if (!nyCelebrated) {
          nyCelebrated = true;
          nyBurst(nyW * 0.28, nyH * 0.3, 42, 2.2);
          nyBurst(nyW * 0.72, nyH * 0.26, 42, 2.3);
          nyBurst(nyW * 0.5, nyH * 0.4, 50, 2.5);
        }
        nyBadge.className = 'dsh-ny-badge is-ny';
        nyBadge.textContent = '\u2726 ' + now.getFullYear() + ' \u65b0\u5e74\u5feb\u4e50 \u2726';
        return;
      }
      nyCelebrated = false;
      nyBadge.className = 'dsh-ny-badge';
      var target = new Date(now.getFullYear() + 1, 0, 1, 0, 0, 0);
      var left = Math.max(0, Math.floor((target.getTime() - now.getTime()) / 1000));
      var hh = Math.floor(left / 3600);
      var mm = Math.floor((left % 3600) / 60);
      var ss = left % 60;
      var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
      nyBadge.textContent = '\u8ddd ' + target.getFullYear() + ' \u5e74\u8fd8\u6709 ' + pad(hh) + ':' + pad(mm) + ':' + pad(ss);
    }

    function buildNewyear() {
      if (typeof document === 'undefined' || !document.head || !document.body) return;
      var doc = document;
      var styleEl = doc.getElementById(NY_STYLE_ID);
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = NY_STYLE_ID;
        styleEl.textContent = NY_CSS;
        doc.head.appendChild(styleEl);
      }
      nyRoot = doc.createElement('div');
      nyRoot.id = NY_ROOT_ID;
      nyRoot.className = 'dsh-ny-root';
      nyRoot.setAttribute('aria-hidden', 'true');
      nyCanvas = doc.createElement('canvas');
      nyCanvas.className = 'dsh-ny-canvas';
      nyRoot.appendChild(nyCanvas);
      nyBadge = doc.createElement('div');
      nyBadge.className = 'dsh-ny-badge';
      nyRoot.appendChild(nyBadge);
      doc.body.appendChild(nyRoot);
      nyCtx = nyCanvas.getContext ? nyCanvas.getContext('2d') : null;
      nyResize();
      window.addEventListener('resize', nyOnResize);
      nyUpdateBadge();
      nyTimer = setInterval(nyUpdateBadge, 500);
      var reduce = false;
      try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (err) { reduce = false; }
      if (!reduce && nyCtx && window.requestAnimationFrame) {
        nyLast = 0;
        nyNext = 0;
        nyRaf = window.requestAnimationFrame(nyFrame);
      }
    }

    function removeNewyear() {
      if (nyTimer !== null) { clearInterval(nyTimer); nyTimer = null; }
      if (nyRaf && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(nyRaf); } catch (err) { /* ignore */ }
      }
      nyRaf = 0;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', nyOnResize);
      }
      if (nyRoot && nyRoot.parentNode) nyRoot.parentNode.removeChild(nyRoot);
      nyRoot = null;
      nyCanvas = null;
      nyCtx = null;
      nyBadge = null;
      nyParticles = [];
      nyRockets = [];
      nyLast = 0;
      nyNext = 0;
      nyCelebrated = false;
      if (typeof document === 'undefined') return;
      var styleEl = document.getElementById(NY_STYLE_ID);
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    }

    function syncNewyear() {
      var want = !disposed && state.city === 'newyear';
      if (!want) {
        if (nyRoot || nyTimer !== null) removeNewyear();
        return;
      }
      if (typeof document === 'undefined' || !document.body) return;
      if (nyRoot && nyRoot.parentNode) return;
      try {
        buildNewyear();
      } catch (err) {
        console.warn('[sky-tint] newyear layer unavailable:', err && err.message ? err.message : err);
      }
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
        var placeCity = (id === 'timeonly' || id === 'newyear') ? CITIES[0] : cityById(id);
        place = { lat: placeCity.lat, lon: placeCity.lon, kind: placeCity.kind };
        state.offworld = placeCity.kind === 'mars';
      }
      var built = buildTokens(id === 'newyear' ? new Date(2027, 0, 1, 0, 5, 0) : new Date(), weather, place);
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
      syncDust();
      syncSnow();
      syncNewyear();
      notify();
    }

    /** Read the current sky once; silent failure keeps the time-only tint. */
    function loadWeather() {
      if (disposed) return;
      var id = readCity();
      state.city = id;
      var city = cityById(id);
      if (id === 'plain' || id === 'timeonly' || id === 'newyear' || city.kind === 'mars') {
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
      } else if (st.city === 'newyear') {
        status = translate('city.newyear');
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
          // Dust storm: two translucent veils sweep across the scene (one
          // each way), a small dust devil sways on the left flank, and dust
          // motes ride the wind.
          children.push(h('span', {
            key: 'dust-veil-1',
            className: 'dsh-sky-dust',
            style: {
              position: 'absolute', left: -26, top: 3.0, width: 30, height: 4.2,
              borderRadius: '50%',
              background: 'linear-gradient(90deg, transparent 0%, ' + fill + ' 28%, ' + fill + ' 72%, transparent 100%)',
              opacity: 0.3, filter: 'blur(0.6px)',
              animationDuration: '11s', animationDelay: '-4s'
            }
          }));
          children.push(h('span', {
            key: 'dust-veil-2',
            className: 'dsh-sky-dust',
            style: {
              position: 'absolute', left: -26, top: 5.4, width: 32, height: 3.2,
              borderRadius: '50%',
              background: 'linear-gradient(90deg, transparent 0%, ' + fill + ' 25%, ' + fill + ' 75%, transparent 100%)',
              opacity: 0.22, filter: 'blur(0.7px)',
              animationDuration: '17s', animationDirection: 'reverse', animationDelay: '-7s'
            }
          }));
          children.push(h('span', {
            key: 'dust-devil',
            className: 'dsh-sky-devil',
            style: {
              position: 'absolute', left: 6.9, top: 4.6, width: 2.6, height: 4.8,
              background: fill, opacity: 0.42,
              clipPath: 'polygon(50% 0, 96% 100%, 4% 100%)'
            }
          }));
          var moteSeeds = [[1.2, 1.6, 7.5, 0], [4.6, 2.2, 9.5, 1.8], [8.5, 1.4, 6.8, 3.1], [12.5, 2.6, 11, 0.9], [16.2, 1.2, 8.4, 4.4], [20.1, 2.0, 10.2, 2.6]];
          for (var mi = 0; mi < moteSeeds.length; mi++) {
            var ms = moteSeeds[mi];
            children.push(h('span', {
              key: 'dust-mote-' + mi,
              className: 'dsh-sky-mote',
              style: {
                position: 'absolute', left: ms[0] - 2, top: ms[1], width: 1.1, height: 1.1,
                borderRadius: '50%', background: fill, opacity: 0.7,
                animationDuration: ms[2] + 's', animationDelay: '-' + ms[3] + 's'
              }
            }));
          }
          return children;
        }
        if (st.city === 'newyear') {
          // A tiny red lantern hanging in the chip for the new year scene.
          children.push(h('span', { key: 'ny-string', style: { position: 'absolute', left: 11.85, top: 0, width: 0.35, height: 2.4, background: 'rgba(245,196,81,.75)' } }));
          children.push(h('span', { key: 'ny-cap-top', style: { position: 'absolute', left: 10.65, top: 2.2, width: 2.75, height: 0.6, borderRadius: 0.2, background: '#f5c451' } }));
          children.push(h('span', { key: 'ny-body', style: { position: 'absolute', left: 9.4, top: 2.8, width: 5.25, height: 4.2, borderRadius: '46% 46% 42% 42% / 50% 50% 46% 46%', background: 'linear-gradient(180deg, #ee4b3c 0%, #d22f27 55%, #a91f1c 100%)', boxShadow: 'inset 0 0 3px rgba(255,220,140,.45)' } }));
          children.push(h('span', { key: 'ny-gold', style: { position: 'absolute', left: 11.55, top: 4.4, width: 0.95, height: 0.95, borderRadius: '50%', background: '#f6c85f' } }));
          children.push(h('span', { key: 'ny-cap-mid', style: { position: 'absolute', left: 10.9, top: 6.35, width: 2.25, height: 0.55, borderRadius: 0.2, background: '#f5c451' } }));
          children.push(h('span', { key: 'ny-cap-bot', style: { position: 'absolute', left: 10.65, top: 6.75, width: 2.75, height: 0.6, borderRadius: 0.2, background: '#f5c451' } }));
          children.push(h('span', { key: 'ny-tassel', style: { position: 'absolute', left: 11.8, top: 7.35, width: 0.45, height: 2.3, borderRadius: '0 0 50% 50%', background: 'linear-gradient(180deg, #f5c451, #e2a63a)' } }));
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
        actionButton('newyear'),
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
      if (st.city !== 'newyear' && st.sunrise !== null && st.sunrise !== undefined && st.sunset !== null && st.sunset !== undefined) {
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
          removeDust();
          removeSnow();
          removeNewyear();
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
      inject: ['theme', 'locale', 'slots', 'std:timer'],
      apply: apply
    };
  }
});
