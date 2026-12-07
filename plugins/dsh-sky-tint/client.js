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
      { id: 'lhasa', lat: 29.65, lon: 91.14 }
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
      lhasa: { bars: [3, 5, 4, 6, 4.5, 3], mark: 'peak', at: 3 }
    };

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

    /** Interpolate hue along the shortest arc. */
    function hueLerp(from, to, t) {
      var delta = ((to - from) % 360 + 540) % 360 - 180;
      return from + delta * t;
    }

    function sampleAt(minutes) {
      var m = ((minutes % 1440) + 1440) % 1440;
      var i = 0;
      while (i < STOPS.length - 2 && STOPS[i + 1].m <= m) i++;
      var a = STOPS[i];
      var b = STOPS[i + 1];
      var span = Math.max(1, b.m - a.m);
      var t = m <= a.m ? 0 : clamp((m - a.m) / span, 0, 1);
      return {
        hue: hueLerp(a.h, b.h, t),
        sat: a.s + (b.s - a.s) * t,
        dl: a.dl + (b.dl - a.dl) * t
      };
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
    function buildTokens(date, weather) {
      var minutes = date.getHours() * 60 + date.getMinutes();
      var sample = sampleAt(minutes);
      var wk = weatherKind(weather && typeof weather.code === 'number' ? weather.code : null);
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
      return { tokens: tokens, phase: phaseKey(minutes), hue: hue, sat: sat };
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
      'city.timeOnly': '只看时辰',
      'city.plain': '恢复主题原色',
      'chip.title': '选天气城市，或收起天色'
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
      'city.timeOnly': 'Time of day only',
      'city.plain': 'Restore theme colors',
      'chip.title': 'Pick a weather city, or turn the tint off'
    };

        var ALL_CITIES = CITIES.concat(typeof PERSONAL_CITIES === 'undefined' ? [] : PERSONAL_CITIES);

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
      weatherFailed: false, stale: false, dark: false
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
      var built = buildTokens(new Date(), weather);
      var stale = !!(weather && weather.at && Date.now() - weather.at > STALE_AFTER);
      state.phase = built.phase;
      state.hue = built.hue;
      state.sat = built.sat;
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
      if (id === 'plain' || id === 'timeonly') {
        weather = null;
        weatherState = 'idle';
        paint();
        return;
      }
      var city = cityById(id);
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
        } else if (st.wx) {
          parts.push(translate('wx.' + st.wx) + (st.temp === null ? '' : ' ' + st.temp + '\u00b0C'));
        } else if (st.stale) {
          parts.push(translate('wx.stale'));
        } else if (st.weatherFailed) {
          parts.push(translate('wx.unknown'));
        } else {
          parts.push(translate('wx.loading'));
        }
        if (st.city !== 'timeonly') parts.push(translate('city.' + st.city));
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
        for (var i = 0; i < count; i++) {
          children.push(h('span', {
            key: 'b' + i,
            style: {
              flex: '1 0 0',
              height: (spec.bars[i] / 12 * 100) + '%',
              background: fill,
              borderRadius: 1,
              alignSelf: 'flex-end'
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
        return children;
      }

      var openPair = React.useState(false);
      var open = openPair[0];
      var setOpen = openPair[1];
      var wrapRef = React.useRef(null);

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
        }, translate('city.' + city.id));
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
          gap: 4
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
        actionButton('plain')
      ]);

      return h('div', {
        ref: wrapRef,
        style: { position: 'relative', display: 'inline-flex' }
      }, [
        h('button', {
          key: 'chip',
          type: 'button',
          title: translate('chip.title'),
          'aria-haspopup': 'menu',
          'aria-expanded': open ? 'true' : 'false',
          onClick: function () { setOpen(!open); },
          style: {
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
            whiteSpace: 'nowrap'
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
