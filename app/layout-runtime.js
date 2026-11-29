/* ============================================================
   Castboard · Layout 运行时（网格 + 传感器状态规则）

   Layout JSON：
     grid:     { cols, rows, gap }
     elements: [{ id, type, name, col, row, colSpan, rowSpan,
                  anchor, visible, z, text, font:{family,size,weight,color} }]
     rules:    [{ id, when:{sensor,equals,forMs}, set:{<id>:{...}},
                  hideOthers, packOthers }]
     seed / accent / presence / maximize / view / slide / zone / title（旧字段仍兼容）

   type → 现有前端控件：
     clock→#clockWrap, date→#date, weather→#wx, home→#home,
     sys→#sys, map→#cm（内含 #mapPanel）, timeline→#tl, text→自建层
   ============================================================ */
(function () {
  'use strict';

  var MAP = {
    clock: '#clockWrap', date: '#date', weather: '#wx', home: '#home',
    sys: '#sys', map: '#cm', timeline: '#tl'
  };
  var ANCHORS = ['fill', 'top-left', 'top-center', 'top-right', 'center-left',
    'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right'];
  var STAGE_W = 1080, STAGE_H = 1920;

  var active = false;
  var snapshots = {};
  var extras = {};
  var lastSeed = '', lastScalars = '', pendingTimer = 0, lastArgs = null;
  var lastState = { activeRules: [], elements: [], boxes: {} };

  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }

  function defaults() {
    return {
      seed: '#6750a4', accent: '#ff5a1f', presence: true, maximize: false,
      view: 'ORBIT', slide: 0, zone: false, title: 'Home → Office',
      grid: { cols: 12, rows: 20, gap: 8 },
      elements: [
        { id: 'clock', type: 'clock', name: '时钟', col: 0, row: 0, colSpan: 7, rowSpan: 3,
          anchor: 'fill', visible: true, z: 2, font: {} },
        { id: 'sys', type: 'sys', name: '系统状态', col: 7, row: 0, colSpan: 5, rowSpan: 1,
          anchor: 'fill', visible: true, z: 2, font: {} },
        { id: 'date', type: 'date', name: '日期', col: 0, row: 3, colSpan: 5, rowSpan: 1,
          anchor: 'fill', visible: true, z: 2, font: {} },
        { id: 'weather', type: 'weather', name: '环境', col: 7, row: 1, colSpan: 5, rowSpan: 4,
          anchor: 'fill', visible: true, z: 1, font: {} },
        { id: 'home', type: 'home', name: '住宅', col: 0, row: 5, colSpan: 3, rowSpan: 5,
          anchor: 'fill', visible: true, z: 1, font: {} },
        { id: 'timeline', type: 'timeline', name: '日程', col: 9, row: 5, colSpan: 3, rowSpan: 6,
          anchor: 'fill', visible: true, z: 1, font: {} },
        { id: 'map', type: 'map', name: '地图', col: 0, row: 11, colSpan: 12, rowSpan: 9,
          anchor: 'fill', visible: true, z: 1, font: {} }
      ],
      rules: [
        {
          id: 'away',
          when: { sensor: 'presence', equals: 'away', forMs: 60000 },
          set: {
            clock: { col: 3, row: 0, colSpan: 6, rowSpan: 3, anchor: 'top-center', visible: true }
          },
          hideOthers: true
        },
        {
          id: 'home',
          when: { sensor: 'presence', equals: 'home', forMs: 0 },
          set: {
            map: { col: 0, row: 4, colSpan: 12, rowSpan: 15, anchor: 'fill', visible: true }
          },
          packOthers: 'top'
        }
      ]
    };
  }

  /* ---------- DOM 接管 / 还原 ---------- */
  function hud() { return document.getElementById('hud'); }
  function ensureActive() {
    if (active) return;
    var h = hud();
    if (!h) return;
    Object.keys(MAP).forEach(function (type) {
      var n = document.querySelector(MAP[type]);
      if (!n) return;
      var r = n.getBoundingClientRect ? n.getBoundingClientRect() : { width: 0, height: 0 };
      snapshots[type] = {
        node: n, parent: n.parentNode, next: n.nextSibling,
        css: n.style.cssText, naturalW: r.width || 0, naturalH: r.height || 0
      };
    });
    var cw = snapshots.clock && snapshots.clock.node;
    if (cw && cw.parentNode !== h && h.appendChild) h.appendChild(cw);
    if (h.classList && h.classList.add) h.classList.add('cb-grid');
    active = true;
  }
  function restore() {
    if (!active) return;
    Object.keys(snapshots).forEach(function (type) {
      var s = snapshots[type];
      if (!s || !s.node) return;
      if (s.node.style) s.node.style.cssText = s.css;
      if (s.node.removeAttribute) { s.node.removeAttribute('data-cb-el'); s.node.removeAttribute('data-cb-id'); }
      if (s.parent && s.parent.insertBefore) {
        try { s.parent.insertBefore(s.node, s.next); } catch (e) { }
      }
    });
    Object.keys(extras).forEach(function (id) {
      if (extras[id] && extras[id].parentNode && extras[id].parentNode.removeChild) {
        extras[id].parentNode.removeChild(extras[id]);
      }
    });
    extras = {};
    var h = hud();
    if (h && h.classList && h.classList.remove) h.classList.remove('cb-grid');
    active = false;
    dispatchResize();
  }
  function dispatchResize() {
    try { window.dispatchEvent(new Event('resize')); } catch (e) { }
  }
  function nodeFor(el) {
    var sel = MAP[el.type];
    if (sel) return document.querySelector(sel);
    if (extras[el.id]) return extras[el.id];
    var h = hud();
    if (!h || !document.createElement) return null;
    var n = document.createElement('div');
    n.className = 'cb-text-el';
    if (n.setAttribute) { n.setAttribute('data-cb-el', ''); n.setAttribute('data-cb-id', el.id); }
    if (h.appendChild) h.appendChild(n);
    extras[el.id] = n;
    return n;
  }

  /* ---------- 规则求值 ---------- */
  function sensorInfo(sensors, key) {
    var s = sensors && sensors[key];
    if (!s) return { value: undefined, ts: 0 };
    return { value: s.value, ts: Number(s.ts) || 0 };
  }
  function evaluate(layout, sensors) {
    var base = (layout.elements || []).map(clone);
    var byId = {};
    base.forEach(function (e) { byId[e.id] = e; });
    var activeRules = [], pendingMs = Infinity;
    var now = Date.now() / 1000;
    (layout.rules || []).forEach(function (r) {
      var w = r.when || {};
      var s = sensorInfo(sensors, w.sensor);
      if (s.value === undefined || (w.equals !== undefined && s.value !== w.equals)) return;
      var delay = num(w.forMs, 0) / 1000;
      var elapsed = now - (s.ts || now);
      if (elapsed < delay) { pendingMs = Math.min(pendingMs, (delay - elapsed) * 1000); return; }
      activeRules.push(r);
    });

    activeRules.forEach(function (r) {
      var set = r.set || {};
      Object.keys(set).forEach(function (id) {
        if (byId[id]) Object.keys(set[id]).forEach(function (k) { byId[id][k] = set[id][k]; });
      });
      var touched = Object.keys(set);
      var others = base.filter(function (e) { return touched.indexOf(e.id) < 0; });
      if (r.hideOthers) others.forEach(function (e) { e.visible = false; });
      if (r.packOthers === 'top' && others.length) {
        var span = Math.max(1, Math.floor(num(layout.grid && layout.grid.cols, 12) / others.length));
        others.forEach(function (e, i) {
          e.visible = true; e.row = 0; e.rowSpan = 2;
          e.col = Math.min(11, i * span); e.colSpan = span;
          e.anchor = 'top-left';
        });
      }
    });
    return { elements: base, activeRules: activeRules.map(function (r) { return r.id; }), pendingMs: pendingMs };
  }

  /* ---------- 几何 ---------- */
  function boxFor(el, grid, snap) {
    var cols = clamp(num(grid.cols, 12), 1, 24), rows = clamp(num(grid.rows, 20), 1, 40);
    var gap = clamp(num(grid.gap, 8), 0, 40);
    var cw = (STAGE_W - gap * 2) / cols, ch = (STAGE_H - gap * 2) / rows;
    var col = clamp(num(el.col, 0), 0, cols - 1), row = clamp(num(el.row, 0), 0, rows - 1);
    var cs = clamp(num(el.colSpan, 1), 1, cols - col), rs = clamp(num(el.rowSpan, 1), 1, rows - row);
    var area = {
      left: gap + col * cw + gap / 2, top: gap + row * ch + gap / 2,
      width: Math.max(8, cs * cw - gap), height: Math.max(8, rs * ch - gap)
    };
    var anchor = el.anchor || 'fill';
    if (anchor === 'fill' || !snap || !snap.naturalW || !snap.naturalH) return area;
    var w = Math.min(area.width, snap.naturalW), h = Math.min(area.height, snap.naturalH);
    var left = area.left, top = area.top;
    if (anchor.indexOf('center') >= 0 && anchor.indexOf('center-left') < 0) left = area.left + (area.width - w) / 2;
    else if (anchor.indexOf('right') >= 0) left = area.left + area.width - w;
    if (anchor.indexOf('bottom') >= 0) top = area.top + area.height - h;
    else if (anchor === 'center' || anchor === 'center-left' || anchor === 'center-right') top = area.top + (area.height - h) / 2;
    return { left: left, top: top, width: w, height: h };
  }

  /* ---------- 应用到 DOM ---------- */
  function applyScalars(layout) {
    var sig = JSON.stringify([layout.seed, layout.accent, layout.presence, layout.maximize,
      layout.view, layout.slide, layout.zone, layout.title]);
    if (sig === lastScalars) return;
    lastScalars = sig;
    var seed = layout.seed || layout.accent || (window.CastboardTheme ? window.CastboardTheme.defaultSeed : '#6750a4');
    if (seed !== lastSeed && window.CastboardTheme) { window.CastboardTheme.setSeed(seed); lastSeed = seed; }
    var m = window.__mirror || {};
    if (layout.accent && m.setAccent) m.setAccent(String(layout.accent));
    if (typeof layout.presence === 'boolean' && m.setActive) m.setActive(layout.presence);
    if (typeof layout.maximize === 'boolean' && m.setMax) m.setMax(layout.maximize);
    if (layout.view && m.setView) m.setView(String(layout.view));
    if (typeof layout.slide === 'number' && m.goSlide) m.goSlide(layout.slide);
    if (typeof layout.zone === 'boolean' && m.setZone) m.setZone(layout.zone);
    if (layout.title) {
      var t = document.getElementById('maxT');
      if (t) t.textContent = String(layout.title);
    }
  }

  function apply(layout, sensors) {
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = 0; }
    lastArgs = { layout: layout, sensors: sensors };
    if (!layout || !Array.isArray(layout.elements)) { restore(); lastState = { activeRules: [], elements: [], boxes: {} }; return lastState; }
    ensureActive();
    applyScalars(layout);
    var ev = evaluate(layout, sensors || {});
    var grid = layout.grid || { cols: 12, rows: 20, gap: 8 };
    var boxes = {}, used = {};
    var h = hud();
    ev.elements.forEach(function (el) {
      var n = nodeFor(el);
      if (!n) return;
      used[el.id] = true;
      var snap = snapshots[el.type] || null;
      var box = boxFor(el, grid, snap);
      boxes[el.id] = box;
      if (n.setAttribute) { n.setAttribute('data-cb-el', ''); n.setAttribute('data-cb-id', el.id); }
      var s = n.style || (n.style = {});
      s.position = 'absolute';
      s.left = box.left.toFixed(1) + 'px'; s.top = box.top.toFixed(1) + 'px';
      s.width = box.width.toFixed(1) + 'px'; s.height = box.height.toFixed(1) + 'px';
      s.zIndex = String(num(el.z, 1));
      s.opacity = el.visible === false ? '0' : '1';
      s.pointerEvents = el.visible === false ? 'none' : '';
      s.overflow = 'hidden';
      if (el.type === 'text') {
        s.display = 'flex'; s.alignItems = 'center'; s.justifyContent = 'center';
        s.background = 'rgba(255,255,255,.04)';
        n.textContent = String(el.text || el.name || el.id);
      }
      var f = el.font || {};
      s.fontFamily = f.family || '';
      s.fontWeight = f.weight || '';
      s.color = f.color || '';
      var size = num(f.size, 0);
      if (size > 0) {
        s.fontSize = size + 'px';
        if (n.classList && n.classList.add) n.classList.add('cb-font-size');
      } else {
        s.fontSize = '';
        if (n.classList && n.classList.remove) n.classList.remove('cb-font-size');
      }
    });
    Object.keys(extras).forEach(function (id) {
      if (used[id]) return;
      var n = extras[id];
      if (n && n.parentNode && n.parentNode.removeChild) n.parentNode.removeChild(n);
      delete extras[id];
    });
    lastState = { activeRules: ev.activeRules, elements: ev.elements, boxes: boxes };
    if (ev.pendingMs < Infinity) {
      pendingTimer = setTimeout(function () {
        pendingTimer = 0;
        if (lastArgs) apply(lastArgs.layout, lastArgs.sensors);
      }, Math.max(50, Math.min(ev.pendingMs, 300000)));
    }
    if (h) dispatchResize();
    return lastState;
  }

  function preview(model) {
    var sensors = window.CastboardStore ? window.CastboardStore.sensors() : {};
    return apply(model, sensors);
  }
  function reapply() {
    try { window.dispatchEvent(new CustomEvent('castboard:editorclose')); } catch (e) { }
  }

  window.CastboardLayoutRuntime = {
    defaults: defaults, anchors: ANCHORS, map: MAP,
    apply: apply, preview: preview, restore: restore, reapply: reapply,
    state: function () { return lastState; }
  };
})();
