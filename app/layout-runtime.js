/* ============================================================
   Castboard · Layout 运行时（控件库渲染 + 传感器规则）
   把 layout.elements 渲染成 1080×1920 舞台里的真实控件。

   可创建独立实例（create）：
     - 默认实例绑 #stage，供镜子窗口 / view.js 使用；
     - 编辑器模拟层用 create(simEl, { seedTarget: simEl }) 单独渲染一份，
       字体 / 间距 / 锚点与镜子完全一致，只是整体被 transform 缩小。
   ============================================================ */
(function () {
  'use strict';

  var W = window.CastboardWidgets;
  var STAGE_W = 1080, STAGE_H = 1920;
  var ANCHORS = ['fill', 'top-left', 'top-center', 'top-right', 'center-left',
    'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right'];

  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function $id(id) { return document.getElementById(id); }

  function defaults() {
    return {
      seed: '#6750a4', accent: '#ff5a1f',
      grid: { cols: 12, rows: 20, gap: 8 },
      elements: [
        { id: 'clock', type: 'aosp-digital', name: '数字时钟（原生）', col: 0, row: 0, colSpan: 6, rowSpan: 3,
          anchor: 'fill', visible: true, z: 2,
          font: {}, props: { twentyFour: true, nextAlarm: '07:30', cities: '' } },
        { id: 'calendar', type: 'calendar', name: '日历', col: 6, row: 0, colSpan: 6, rowSpan: 4,
          anchor: 'fill', visible: true, z: 1, font: { family: 'cb:noto-sans-sc', variant: '400' },
          props: { events: '09:00 晨会\n12:30 午餐\n18:30 健身' } },
        { id: 'weather', type: 'weather', name: '天气', col: 0, row: 3, colSpan: 5, rowSpan: 4,
          anchor: 'fill', visible: true, z: 1, font: {}, props: { city: '上海', temp: '14', desc: '晴', showDetail: false, humidity: '62' } },
        { id: 'health', type: 'health', name: '健康', col: 5, row: 3, colSpan: 3, rowSpan: 4,
          anchor: 'fill', visible: true, z: 1, font: {}, props: { metric: 'steps', value: 8420, goal: 10000 } },
        { id: 'commute', type: 'commute', name: '通勤', col: 0, row: 7, colSpan: 12, rowSpan: 6,
          anchor: 'fill', visible: true, z: 1, font: {}, props: { from: '家', to: '公司', eta: '28 MIN', distance: '11.4 km' } },
        { id: 'media', type: 'media', name: '音乐', col: 0, row: 13, colSpan: 6, rowSpan: 2,
          anchor: 'fill', visible: true, z: 1, font: {}, props: { title: '未在播放', artist: '—', playing: false } },
        { id: 'toggles', type: 'toggles', name: '快捷开关', col: 0, row: 15, colSpan: 6, rowSpan: 4,
          anchor: 'fill', visible: true, z: 1, font: {}, props: { wifi: true, bluetooth: false, flashlight: false, dnd: false } },
        { id: 'tasks', type: 'tasks', name: '待办清单', col: 6, row: 13, colSpan: 6, rowSpan: 6,
          anchor: 'fill', visible: true, z: 1, font: {}, props: { items: '☐ 买牛奶\n☑ 回邮件\n☐ 取快递' } }
      ],
      rules: []
    };
  }

  /* 旧版默认模板里的两条规则（有人→地图铺满并把其他控件挤到顶行；无人→只留时钟）。
     它们曾被写进用户保存的布局，配合雷达持续上报 presence，导致全屏与编辑器完全不同。
     这里按签名识别并剔除；用户自己写的规则不受影响。 */
  function isLegacyRule(r) {
    if (!r || typeof r !== 'object') return false;
    var set = r.set || {};
    if (r.id === 'home' && r.packOthers === 'top' && set.map) return true;
    if (r.id === 'away' && r.hideOthers && set.clock) return true;
    return false;
  }
  function cleanRules(rules) {
    return (Array.isArray(rules) ? rules : []).filter(function (r) { return !isLegacyRule(r); });
  }
  function exampleRules() {
    return [
      { id: 'example-away', when: { sensor: 'presence', equals: 'away', forMs: 60000 },
        set: {}, hideOthers: false }
    ];
  }

  function sensorInfo(sensors, key) {
    var s = sensors && sensors[key];
    if (!s) return { value: undefined, ts: 0 };
    return { value: s.value, ts: Number(s.ts) || 0 };
  }
  function evaluate(layout, sensors, skipRules) {
    var base = (layout.elements || []).map(clone);
    var byId = {};
    base.forEach(function (e) { byId[e.id] = e; });
    var activeRules = [], pendingMs = Infinity;
    if (skipRules) return { elements: base, activeRules: [], pendingMs: Infinity };
    var now = Date.now() / 1000;
    cleanRules(layout.rules).forEach(function (r) {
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
          e.col = Math.min(11, i * span); e.colSpan = span; e.anchor = 'top-left';
        });
      }
    });
    return { elements: base, activeRules: activeRules.map(function (r) { return r.id; }), pendingMs: pendingMs };
  }

  function boxFor(el, grid) {
    var cols = clamp(num(grid.cols, 12), 1, 24), rows = clamp(num(grid.rows, 20), 1, 40);
    var gap = clamp(num(grid.gap, 8), 0, 40);
    var cw = (STAGE_W - gap * 2) / cols, ch = (STAGE_H - gap * 2) / rows;
    var col = clamp(num(el.col, 0), 0, cols - 1), row = clamp(num(el.row, 0), 0, rows - 1);
    var cs = clamp(num(el.colSpan, 1), 1, cols - col), rs = clamp(num(el.rowSpan, 1), 1, rows - row);
    return {
      left: gap + col * cw + gap / 2, top: gap + row * ch + gap / 2,
      width: Math.max(8, cs * cw - gap), height: Math.max(8, rs * ch - gap)
    };
  }

  function anchorFlex(a) {
    var v = a || 'fill';
    if (v === 'fill') return { display: 'block', alignItems: 'stretch', justifyContent: 'stretch', textAlign: 'left' };
    var ai = v.indexOf('top') >= 0 ? 'flex-start' : (v.indexOf('bottom') >= 0 ? 'flex-end' : 'center');
    var jc = v.indexOf('left') >= 0 ? 'flex-start' : (v.indexOf('right') >= 0 ? 'flex-end' : 'center');
    var ta = v.indexOf('left') >= 0 ? 'left' : (v.indexOf('right') >= 0 ? 'right' : 'center');
    return { display: 'flex', alignItems: ai, justifyContent: jc, textAlign: ta };
  }

  /* ---------- 独立运行时实例 ---------- */
  function createRuntime(container, opts) {
    opts = opts || {};
    var nodes = {}, active = false;
    var pendingTimer = 0, lastArgs = null, lastRoute = null, lastSeed = '', lastScalars = '';
    var lastState = { activeRules: [], elements: [], boxes: {} };

    function applyScalars(layout) {
      var sig = JSON.stringify([layout.seed, layout.accent]);
      if (sig === lastScalars) return;
      lastScalars = sig;
      var seed = layout.seed || layout.accent || (window.CastboardTheme ? window.CastboardTheme.defaultSeed : '#6750a4');
      if (seed === lastSeed || !window.CastboardTheme) return;
      lastSeed = seed;
      // 模拟层把色板写到自己的容器，不污染整个客户端主题
      if (opts.seedTarget) window.CastboardTheme.applyTo(opts.seedTarget, seed);
      else window.CastboardTheme.setSeed(seed);
    }

    function apply(layout, sensors) {
      if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = 0; }
      lastArgs = { layout: layout, sensors: sensors };
      if (!layout || !Array.isArray(layout.elements)) {
        Object.keys(nodes).forEach(function (id) { var n = nodes[id]; if (n && n.parentNode) n.parentNode.removeChild(n); });
        nodes = {}; lastState = { activeRules: [], elements: [], boxes: {} }; return lastState;
      }
      applyScalars(layout);
      var ev = evaluate(layout, sensors || {}, opts.skipRules);
      var grid = layout.grid || { cols: 12, rows: 20, gap: 8 };
      var boxes = {}, used = {};
      ev.elements.forEach(function (el) {
        // 旧类型迁移：date→calendar 等，兼容历史保存的布局
        var t = W.migrate ? W.migrate(el.type) : el.type;
        if (t !== el.type) { el.type = t; }
        var w = W.get(el.type);
        if (!w) return;
        used[el.id] = true;
        var node = nodes[el.id];
        // props 或类型或尺寸变了就重建（否则 update 只刷新内容，改不了结构）
        var sig = JSON.stringify([el.type, el.props, el.colSpan, el.rowSpan]);
        if (node && node.__sig !== sig) {
          if (node.parentNode) node.parentNode.removeChild(node);
          delete nodes[el.id]; node = null;
        }
        if (!node) {
          var ctx0 = { now: new Date(), sensors: sensors || {}, route: lastRoute };
          node = W.create(el, ctx0);
          if (node) {
            node.__sig = sig; nodes[el.id] = node;
            W.update(node, el, ctx0);   // 立即填充真实内容，避免先闪一下占位文字（00:00 / —）
          }
        }
        if (!node) return;
        if (!node.parentNode) container.appendChild(node);
        var box = boxFor(el, grid);
        boxes[el.id] = box;
        var s = node.style;
        s.position = 'absolute';
        s.left = box.left.toFixed(1) + 'px'; s.top = box.top.toFixed(1) + 'px';
        s.width = box.width.toFixed(1) + 'px'; s.height = box.height.toFixed(1) + 'px';
        s.zIndex = String(num(el.z, 1));
        s.opacity = el.visible === false ? '0' : '1';
        s.pointerEvents = el.visible === false ? 'none' : '';
        s.overflow = 'hidden';
        s.boxSizing = 'border-box';
        // fill = 撑满格子，保留控件自己的内部排版（不覆盖 display/对齐）；
        // 其余锚点才改写对齐方式（编辑器与全屏走同一段代码，结果一致）
        if ((el.anchor || 'fill') === 'fill') {
          s.display = ''; s.alignItems = ''; s.justifyContent = ''; s.textAlign = '';
        } else {
          var af = anchorFlex(el.anchor);
          s.display = af.display; s.alignItems = af.alignItems; s.justifyContent = af.justifyContent;
          s.textAlign = af.textAlign;
        }
        if (node.setAttribute) { node.setAttribute('data-cb-el', ''); node.setAttribute('data-cb-id', el.id); }
        var f = (window.CastboardFonts ? window.CastboardFonts.cssFor(el.font) : null) || el.font || {};
        s.fontFamily = f.family || '';
        s.fontWeight = f.weight || '';
        if (f.style) s.fontStyle = f.style;
        s.color = f.color || '';
        var size = num(f.size, 0);
        if (size > 0) { s.fontSize = size + 'px'; if (node.classList) node.classList.add('cb-font-size'); }
        else { s.fontSize = ''; if (node.classList) node.classList.remove('cb-font-size'); }
      });
      Object.keys(nodes).forEach(function (id) {
        if (used[id]) return;
        var n = nodes[id];
        if (n && n.parentNode) n.parentNode.removeChild(n);
        delete nodes[id];
      });
      lastState = { activeRules: ev.activeRules, elements: ev.elements, boxes: boxes };
      if (ev.pendingMs < Infinity) {
        pendingTimer = setTimeout(function () {
          pendingTimer = 0;
          if (lastArgs) apply(lastArgs.layout, lastArgs.sensors);
        }, Math.max(50, Math.min(ev.pendingMs, 300000)));
      }
      return lastState;
    }

    function tick() {
      var sensors = window.CastboardStore ? window.CastboardStore.sensors() : {};
      var now = new Date();
      var els = lastState.elements || [];
      for (var i = 0; i < els.length; i++) {
        var el = els[i], node = nodes[el.id];
        if (node) W.update(node, el, { now: now, sensors: sensors, route: lastRoute });
      }
    }

    function restore() {
      Object.keys(nodes).forEach(function (id) { var n = nodes[id]; if (n && n.parentNode) n.parentNode.removeChild(n); });
      nodes = {};
      if (container && container.parentNode) container.parentNode.removeChild(container);
      active = false;
      lastState = { activeRules: [], elements: [], boxes: {} };
    }

    return {
      apply: apply, tick: tick, restore: restore,
      setRoute: function (r) { lastRoute = r; },
      state: function () { return lastState; },
      get boxes() { return lastState.boxes; }
    };
  }

  /* ---------- 默认实例：绑 #stage（镜子窗口） ---------- */
  var stageContainer = null, defaultRt = null;
  function ensureStageContainer() {
    if (!stageContainer) {
      var stage = $id('stage');
      if (stage) {
        stageContainer = document.createElement('div');
        stageContainer.id = 'cbMirror';
        stageContainer.className = 'cb-mirror';
        stage.appendChild(stageContainer);
      }
    }
    return stageContainer;
  }
  function defaultRuntime() {
    if (!defaultRt) defaultRt = createRuntime(ensureStageContainer(), {});
    return defaultRt;
  }
  function reapply() { try { window.dispatchEvent(new CustomEvent('castboard:editorclose')); } catch (e) { } }

  window.CastboardLayoutRuntime = {
    defaults: defaults, anchors: ANCHORS, boxFor: boxFor, evaluate: evaluate,
    cleanRules: cleanRules, exampleRules: exampleRules,
    STAGE_W: STAGE_W, STAGE_H: STAGE_H,
    create: createRuntime,
    apply: function (l, s) { return defaultRuntime().apply(l, s); },
    preview: function (m) { return defaultRuntime().apply(m, window.CastboardStore ? window.CastboardStore.sensors() : {}); },
    restore: function () { if (defaultRt) defaultRt.restore(); defaultRt = null; stageContainer = null; },
    reapply: reapply,
    tick: function () { if (defaultRt) defaultRt.tick(); },
    setRoute: function (r) { if (defaultRt) defaultRt.setRoute(r); },
    state: function () { return defaultRt ? defaultRt.state() : { activeRules: [], elements: [], boxes: {} }; }
  };
})();
