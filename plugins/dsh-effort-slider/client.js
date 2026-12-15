/**
 * Client half of dsh-effort-slider.
 *
 * A compact, particle-lit reasoning-effort slider in the composer tool row,
 * next to the model selector. The data path mirrors the built-in model
 * selector exactly:
 *   inject `sessions`, `remote`, `remote.session`, `remote.models`
 *   selection  <- sessions.binding(id).session.projections.faceOf('modelSelection')
 *   catalog    <- ctx.remote.models.catalog()         -> { ok, value }   (DSH 0.3+)
 *   commit     <- ctx.remote.session.selectModel()    -> { ok, value }
 */
window.__ModuleLoader__.load({
  id: 'dsh-effort-slider',
  factory(require) {
    var React = require('react');
    var h = React.createElement;

    var NS = 'dsh-effort-slider';

    var DICT_ZH = {
      'effort.aria': '推理等级',
      'effort.failed': '推理等级切换失败',
      'effort.unavailable': '推理等级接口不可用（客户端需提供 remote.models）',
      'effort.unavailableShort': '推理 ⚠',
      'effort.keys': 'Alt+Shift+↑/↓ 切档'
    };
    var DICT_EN = {
      'effort.aria': 'Reasoning effort',
      'effort.failed': 'Could not switch the reasoning effort',
      'effort.unavailable': 'Reasoning-effort API unavailable (the Client must provide remote.models)',
      'effort.unavailableShort': 'Reasoning ⚠',
      'effort.keys': 'Alt+Shift+↑/↓ to change'
    };

    var KEYFRAMES =
      '@keyframes dsh-effort-drift{' +
      '0%{transform:translate3d(0,6px,0) scale(.4);opacity:0}' +
      '22%{opacity:var(--dsh-p-opacity,.35)}' +
      '100%{transform:translate3d(var(--dsh-p-dx,0),-26px,0) scale(1);opacity:0}}' +
      '@keyframes dsh-effort-flow{' +
      '0%{background-position:0% 50%}' +
      '100%{background-position:200% 50%}}' +
      '@keyframes dsh-effort-spark{' +
      '0%{transform:translate(-50%,-50%) scale(1.1);opacity:.95}' +
      '100%{transform:translate(-50%,-50%) translate(var(--bx,0),var(--by,0)) scale(.2);opacity:0}}' +
      '@keyframes dsh-effort-ring{' +
      '0%{transform:translate(-50%,-50%) scale(.35);opacity:.85}' +
      '100%{transform:translate(-50%,-50%) scale(3.4);opacity:0}}' +
      '@keyframes dsh-effort-ripple{' +
      '0%{transform:translate(-50%,-50%) scale(.3);opacity:.9}' +
      '100%{transform:translate(-50%,-50%) scale(4.4);opacity:0}}' +
      '@keyframes dsh-effort-flash{' +
      '0%{opacity:.34}' +
      '100%{opacity:0}}' +
      '.dsh-effort-range{-webkit-appearance:none;appearance:none;background:transparent;' +
      'height:14px;width:64px;margin:0;position:relative;z-index:1;cursor:pointer}' +
      '.dsh-effort-range::-webkit-slider-runnable-track{height:4px;border-radius:2px;' +
      'background:linear-gradient(90deg,hsl(var(--dsh-h1,200),90%,62%),hsl(var(--dsh-h2,275),85%,66%),hsl(var(--dsh-h3,330),85%,66%))}' +
      '.dsh-effort-range::-webkit-slider-thumb{-webkit-appearance:none;width:12px;height:12px;' +
      'margin-top:-4px;border-radius:50%;' +
      'background:radial-gradient(circle at 35% 30%,#ffffff,hsl(var(--dsh-h2,280),90%,64%));' +
      'box-shadow:0 0 10px hsla(var(--dsh-h2,280),90%,64%,.9)}';

    /** left offset %, delay s, duration s, drift px */
    var PARTICLES = [
      [7, 0.0, 3.2, -5],
      [17, 0.5, 2.8, 4],
      [28, 1.1, 3.6, -3],
      [39, 0.2, 3.0, 6],
      [50, 0.8, 4.0, -6],
      [61, 1.4, 3.3, 3],
      [72, 0.35, 3.8, -4],
      [83, 1.0, 2.9, 5],
      [93, 0.15, 4.2, -2]
    ];

    var ctxRef = null;
    var translate = function (key) { return key; };
    var latest = null;
    var commitTimer = null;

    function findModel(catalog, providerId, modelId) {
      var groups = (catalog && catalog.groups) || [];
      for (var i = 0; i < groups.length; i++) {
        if (groups[i].id !== providerId) continue;
        var models = groups[i].models || [];
        for (var j = 0; j < models.length; j++) {
          if (models[j].id === modelId) return models[j];
        }
      }
      return null;
    }

    function Empty() { return null; }

    function EffortSlider(props) {
      props = props || {};
      var sessionId = props.sessionId;
      var pair = React.useState(null);
      var state = pair[0];
      var setState = pair[1];
      var huePair = React.useState(210);
      var hue = huePair[0];
      var setHue = huePair[1];
      var burstPair = React.useState(0);
      var burstId = burstPair[0];
      var setBurst = burstPair[1];
      var ripplePair = React.useState([]);
      var ripples = ripplePair[0];
      var setRipples = ripplePair[1];
      var problemPair = React.useState(null);
      var problem = problemPair[0];
      var setProblem = problemPair[1];
      var stateRef = React.useRef(null);
      stateRef.current = state;
      var slideRef = React.useRef(null);

      React.useEffect(function () {
        function readHue() {
          try {
            var raw = '';
            if (typeof window !== 'undefined' && window.getComputedStyle) {
              raw = window.getComputedStyle(document.documentElement).getPropertyValue('--dsw-alias-bg-base') || '';
            }
            if (!raw && ctxRef && ctxRef.theme) {
              var snapshot = ctxRef.theme.getTheme();
              var tokens = (snapshot && snapshot.active && snapshot.active.tokens) || {};
              raw = tokens['--dsw-alias-bg-base'] || '';
            }
            var match = /hsl\(\s*([-\d.]+)/.exec(raw);
            if (match) setHue(Number(match[1]));
          } catch (err) { /* keep the fallback hue */ }
        }
        readHue();
        var off = null;
        try {
          off = ctxRef && ctxRef.theme ? ctxRef.on('theme/change', readHue) : null;
        } catch (err) { /* theme listener unavailable */ }
        return function () {
          if (typeof off === 'function') off();
        };
      }, []);

      React.useEffect(function () {
        var alive = true;
        var face = null;
        var unsubscribe = null;
        var cached = null;
        setProblem(null);

        function currentSelection() {
          var snapshot = face.getSnapshot();
          if (!snapshot) return null;
          return snapshot.next || snapshot.current || snapshot;
        }

        function renderFrom(selection) {
          if (!alive || !cached || !selection) return;
          var model = findModel(cached, selection.provider, selection.model);
          var reasoning = model && model.reasoning;
          var efforts = (reasoning && reasoning.efforts) || [];
          if (efforts.length < 2) {
            setProblem(null);
            return;
          }
          var currentId = selection.reasoningEffort || reasoning.defaultEffort || efforts[0].id;
          var index = 0;
          for (var i = 0; i < efforts.length; i++) {
            if (efforts[i].id === currentId) { index = i; break; }
          }
          latest = {
            sessionId: sessionId,
            provider: selection.provider,
            model: selection.model,
            efforts: efforts
          };
          setState({
            efforts: efforts,
            index: index,
            error: null
          });
          setProblem(null);
        }

        try {
          if (!ctxRef || !ctxRef.sessions || !ctxRef.remote || !ctxRef.remote.session || !ctxRef.remote.models) return undefined;
          var binding = ctxRef.sessions.binding(sessionId);
          if (!binding) return undefined;
          face = binding.session.projections.faceOf('modelSelection');
          unsubscribe = face.subscribe(function () {
            if (cached) renderFrom(currentSelection());
          });
          Promise.resolve()
            .then(function () { return ctxRef.remote.models.catalog(); })
            .then(function (response) {
              if (!response || response.ok !== true) {
                throw new Error(response && response.error ? response.error.code : 'catalog failed');
              }
              cached = response.value;
              renderFrom(currentSelection());
            })
            .catch(function (err) {
              console.warn('[effort-slider] model catalog unavailable:', err && err.message ? err.message : err);
              setProblem(translate('effort.unavailable'));
            });
        } catch (err) {
          console.warn('[effort-slider] setup failed:', err && err.message ? err.message : err);
          setProblem(translate('effort.unavailable'));
          return undefined;
        }

        return function () {
          alive = false;
          if (typeof unsubscribe === 'function') unsubscribe();
        };
      }, [sessionId]);

      React.useEffect(function () {
        return function () {
          if (commitTimer !== null) {
            clearTimeout(commitTimer);
            commitTimer = null;
          }
        };
      }, []);

      React.useEffect(function () {
        function onKey(event) {
          if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
          var dir = 0;
          if (event.key === 'ArrowUp' || event.key === 'Up') dir = 1;
          else if (event.key === 'ArrowDown' || event.key === 'Down') dir = -1;
          if (!dir) return;
          var st = stateRef.current;
          if (!st || !st.efforts || st.efforts.length < 2) return;
          var next = st.index + dir;
          if (next < 0) next = 0;
          if (next > st.efforts.length - 1) next = st.efforts.length - 1;
          if (next === st.index) return;
          if (event.preventDefault) event.preventDefault();
          if (slideRef.current) slideRef.current(next);
        }
        document.addEventListener('keydown', onKey);
        return function () { document.removeEventListener('keydown', onKey); };
      }, []);

      if (!state) {
        if (!problem) return null;
        return h('span', {
          title: problem,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            height: 22,
            padding: '0 8px',
            border: '1px dashed var(--dsw-alias-state-warn-primary)',
            borderRadius: 999,
            color: 'var(--dsw-alias-state-warn-primary)',
            font: 'inherit',
            fontSize: 11,
            whiteSpace: 'nowrap'
          }
        }, translate('effort.unavailableShort'));
      }

      function send(nextIndex) {
        var info = latest;
        if (!info || !info.efforts[nextIndex]) return;
        var effort = info.efforts[nextIndex];
        var remote = ctxRef && ctxRef.remote && ctxRef.remote.session;
        if (!remote) return;
        Promise.resolve()
          .then(function () {
            return remote.selectModel({
              sessionId: info.sessionId,
              provider: info.provider,
              model: info.model,
              reasoningEffort: effort.id
            });
          })
          .then(function (response) {
            if (!response || response.ok !== true) {
              throw new Error(response && response.error ? response.error.code : 'selectModel failed');
            }
          })
          .catch(function (err) {
            console.warn('[effort-slider] selectModel failed:', err && err.message ? err.message : err);
            setState(function (prev) {
              return prev ? Object.assign({}, prev, { error: translate('effort.failed') }) : prev;
            });
          });
      }

      function slide(nextIndex) {
        setState(function (prev) {
          return prev ? Object.assign({}, prev, { index: nextIndex, error: null }) : prev;
        });
        setBurst(function (count) { return count + 1; });
        var total = state && state.efforts ? state.efforts.length : 2;
        var nextLeft = Math.round(6 + (total > 1 ? nextIndex / (total - 1) : 0) * 52);
        setRipples(function (prev) {
          var id = prev.length > 0 ? prev[prev.length - 1].id + 1 : 1;
          return prev.concat([{ id: id, left: nextLeft }]).slice(-3);
        });
        if (commitTimer !== null) clearTimeout(commitTimer);
        commitTimer = setTimeout(function () {
          commitTimer = null;
          send(nextIndex);
        }, 260);
      }

      slideRef.current = slide;

      var efforts = state.efforts;
      var index = state.index;
      var current = efforts[index] || efforts[0];
      var activity = efforts.length > 1 ? index / (efforts.length - 1) : 0;
      var h1 = hue - 32;
      var h2 = hue;
      var h3 = hue + 32;
      var progress = efforts.length > 1 ? index / (efforts.length - 1) : 0;
      var burstLeft = Math.round(6 + progress * 52);
      var burstChildren = [];
      if (burstId > 0) {
        for (var b = 0; b < 8; b++) {
          var angle = (Math.PI * 2 * b) / 8;
          burstChildren.push(h('span', {
            key: 's' + b,
            style: {
              position: 'absolute', left: 0, top: 0, width: 3, height: 3,
              borderRadius: '50%',
              background: 'hsl(' + (hue - 24 + b * 6) + ', 95%, 72%)',
              '--bx': (Math.cos(angle) * 17).toFixed(1) + 'px',
              '--by': (Math.sin(angle) * 13).toFixed(1) + 'px',
              animation: 'dsh-effort-spark .44s ease-out forwards'
            }
          }));
        }
      }

      var particles = [];
      for (var p = 0; p < PARTICLES.length; p++) {
        var seed = PARTICLES[p];
        var lit = p / PARTICLES.length <= activity;
        var duration = Math.max(0.7, seed[2] - activity * 2.2);
        particles.push(h('span', {
          key: 'p' + p,
          style: {
            position: 'absolute',
            bottom: 1,
            left: seed[0] + '%',
            width: lit ? 3 : 2,
            height: lit ? 3 : 2,
            borderRadius: '50%',
            background: 'hsl(var(--dsh-hp), 90%, ' + (64 + (p % 3) * 4) + '%)',
            opacity: 0,
            pointerEvents: 'none',
            animation: 'dsh-effort-drift ' + duration.toFixed(2) + 's linear ' + seed[1] + 's infinite',
            '--dsh-hp': hue - 36 + p * 9,
            '--dsh-p-dx': seed[3] + 'px',
            '--dsh-p-opacity': (0.2 + activity * 0.55).toFixed(2)
          }
        }));
      }

      return h('label', {
        title: (state.error ? translate('effort.failed') + ' · ' : '') + (current ? current.name : '') + ' · ' + translate('effort.keys'),
        style: {
          position: 'relative',
          overflow: 'hidden',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          height: 22,
          padding: '0 9px',
          border: '1px solid ' + (state.error ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-border-l1)'),
          borderRadius: 999,
          background: 'var(--dsw-alias-bg-layer-1)',
          color: 'var(--dsw-alias-label-secondary)',
          font: 'inherit',
          fontSize: 11,
          whiteSpace: 'nowrap',
          boxShadow: '0 0 ' + (6 + activity * 10).toFixed(0) + 'px -3px hsla(' + h2 + ', 90%, 62%, .9)',
          transition: 'box-shadow .3s ease',
          '--dsh-h1': h1,
          '--dsh-h2': h2,
          '--dsh-h3': h3
        }
      }, [
        h('style', { key: 'style' }, KEYFRAMES),
        h('span', {
          key: 'aurora',
          'aria-hidden': 'true',
          style: {
            position: 'absolute',
            inset: -10,
            background: 'linear-gradient(100deg, hsla(var(--dsh-h1,200),95%,62%,.85), hsla(var(--dsh-h2,275),90%,64%,.85), hsla(var(--dsh-h3,330),90%,64%,.85), hsla(var(--dsh-h1,200),95%,62%,.85))',
            backgroundSize: '200% 100%',
            filter: 'blur(9px)',
            opacity: (0.08 + activity * 0.42).toFixed(2),
            animation: 'dsh-effort-flow ' + (7 - activity * 5.2).toFixed(2) + 's linear infinite',
            transition: 'opacity .35s ease',
            pointerEvents: 'none'
          }
        }),
        h('span', { key: 'sparks', 'aria-hidden': 'true', style: { position: 'absolute', inset: 0, pointerEvents: 'none' } }, particles),
        h('span', {
          key: 'label',
          style: { position: 'relative', zIndex: 1, color: 'var(--dsw-alias-label-tertiary)' }
        }, translate('effort.aria')),
        h('span', {
          key: 'rangeWrap',
          style: { position: 'relative', display: 'inline-flex', alignItems: 'center', zIndex: 1 }
        }, [
          h('input', {
            key: 'range',
            className: 'dsh-effort-range',
            type: 'range',
            min: 0,
            max: efforts.length - 1,
            step: 1,
            value: index,
            'aria-label': translate('effort.aria'),
            onChange: function (event) { slide(Number(event.target.value)); },
            style: { width: 64, margin: 0, cursor: 'pointer' }
          }),
          ripples.length > 0 ? h('span', {
            key: 'rippleLayer',
            'aria-hidden': 'true',
            style: { position: 'absolute', inset: 0, pointerEvents: 'none' }
          }, ripples.map(function (ripple) {
            return h('span', {
              key: 'r' + ripple.id,
              style: { position: 'absolute', left: ripple.left + 'px', top: '50%', width: 0, height: 0 }
            }, [
              h('span', {
                key: 'a',
                style: {
                  position: 'absolute', left: 0, top: 0, width: 10, height: 10, borderRadius: '50%',
                  border: '1.5px solid hsla(' + h2 + ',95%,72%,.85)',
                  animation: 'dsh-effort-ripple .72s ease-out forwards'
                }
              }),
              h('span', {
                key: 'b',
                style: {
                  position: 'absolute', left: 0, top: 0, width: 10, height: 10, borderRadius: '50%',
                  border: '1px solid hsla(' + h3 + ',95%,72%,.55)',
                  animation: 'dsh-effort-ripple .72s ease-out .14s forwards'
                }
              })
            ]);
          })) : null,
          burstId > 0 ? h('span', {
            key: 'flash-' + burstId,
            'aria-hidden': 'true',
            style: {
              position: 'absolute', inset: -8, pointerEvents: 'none',
              background: 'radial-gradient(circle at ' + (burstLeft + 8) + 'px 50%, hsla(' + h2 + ',95%,72%,.5), transparent 62%)',
              animation: 'dsh-effort-flash .32s ease-out forwards'
            }
          }) : null,
          burstId > 0 ? h('span', {
            key: 'burst-' + burstId,
            'aria-hidden': 'true',
            style: { position: 'absolute', left: burstLeft + 'px', top: '50%', width: 0, height: 0, pointerEvents: 'none' }
          }, burstChildren) : null
        ]),
        h('span', {
          key: 'value',
          style: {
            position: 'relative', zIndex: 1, minWidth: 26, textAlign: 'center',
            color: 'var(--dsw-alias-label-primary)'
          }
        }, current ? current.name : '')
      ]);
    }

    /** Render boundary: a thrown component would blank the slot entry. */
    function EffortSliderSafe(props) {
      try {
        return EffortSlider(props);
      } catch (err) {
        console.error('[effort-slider] render failed:', err);
        return h(Empty);
      }
    }

    function apply(ctx) {
      ctxRef = ctx;
      translate = ctx.locale.bind(NS);

      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: DICT_ZH, en: DICT_EN });
      });

      ctx.slots.inject('conversation.input.right', function () {
        return ctx.slots.register({
          name: 'conversation.input.right',
          id: 'effort-slider',
          order: 10
        }, EffortSliderSafe);
      });
    }

    return {
      inject: ['locale', 'slots', 'sessions', 'remote', 'remote.session', 'remote.models', 'theme'],
      apply: apply
    };
  }
});
