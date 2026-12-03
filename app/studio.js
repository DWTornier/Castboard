/* ============================================================
   Castboard · 制作器（手机主屏式）
   左侧控件库点选/拖入，中间网格吸附画布内直接渲染真实控件（实时预览），
   右侧改字体（内置字体库 家族+变体）/锚点/参数/逻辑规则/避让。
   每次改动都 debounce 发布 layout.set + layout.bind，镜子窗口随即同步。
   ============================================================ */
(function () {
  'use strict';

  var W = window.CastboardWidgets, rt = window.CastboardLayoutRuntime, store = window.CastboardStore;
  var TS = window.TornierService || { uid: 'v-local' };
  var F = window.CastboardFonts;
  var root = null, model = null, selected = null, onSave = null, openFlag = false, drag = null;
  var currentId = null, publishTimer = 0, previewNodes = [];

  var NUM_KEYS = { col: 1, row: 1, colSpan: 1, rowSpan: 1, z: 1, 'font.size': 1, 'props.strength': 0 };
  var WIDGET_ICONS = {
    clock: 'schedule', date: 'calendar_month', weather: 'cloud', map: 'route',
    text: 'text_fields', radar: 'radar', spacer: 'space_dashboard'
  };
  var GUIDE_ZH = '点控件库里的控件即可加入画布，拖到想要的位置、拉右下角改大小；右侧改属性。改动会实时同步，点「进入全屏」看镜子效果（Esc 返回）。';
  var GUIDE_EN = 'Click a widget to add it to the canvas, drag to position, pull the bottom-right corner to resize. Edit properties on the right. Changes sync live — hit Enter Fullscreen to see the mirror (Esc to return).';

  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function $ (id) { return document.getElementById(id); }
  function find(id) { return (model.elements || []).filter(function (e) { return e.id === id; })[0] || null; }
  function cols() { return clamp(num(model.grid && model.grid.cols, 12), 1, 24); }
  function rows() { return clamp(num(model.grid && model.grid.rows, 20), 1, 40); }
  function isEn() { return window.CastboardI18n && window.CastboardI18n.get() === 'en'; }
  function node(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k === 'value') n.value = attrs[k];
      else if (k === 'checked') n.checked = !!attrs[k];
      else if (k === 'onclick') n.addEventListener('click', attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }

  function build() {
    root = document.createElement('div');
    root.id = 'cbStudio';
    root.innerHTML = `
      <div class="st-top">
        <span class="t">制作器</span>
        <input id="stName" placeholder="Layout 名称">
        <span class="cap">列</span><input id="stCols" type="number" min="1" max="24" value="12">
        <span class="cap">行</span><input id="stRows" type="number" min="1" max="40" value="20">
        <span class="sp"></span>
        <span id="stSaved" class="st-saved"></span>
        <button id="stFull" class="btn primary">进入全屏</button>
        <button id="stSave" class="btn">保存并同步</button>
      </div>
      <div class="st-guide" id="stGuide">
        <span class="material-symbols-rounded">touch_app</span>
        <span id="stGuideText">${GUIDE_ZH}</span>
      </div>
      <div class="st-main">
        <div class="st-side">
          <h4>控件库</h4>
          <div class="st-pal" id="stPal"></div>
        </div>
        <div class="st-center"><div class="st-canvas" id="stCanvas"></div></div>
        <div class="st-side right">
          <h4>属性</h4>
          <div id="stProps"></div>
          <h4 style="margin-top:18px">逻辑规则 (JSON)</h4>
          <div class="st-prop"><textarea id="stRules" spellcheck="false"></textarea></div>
          <div class="st-actions"><button id="stExample" class="btn tiny">插入示例规则</button></div>
          <div class="st-err" id="stErr"></div>
        </div>
      </div>`;
    (document.getElementById('stHost') || document.getElementById('pane-studio') || document.body).appendChild(root);

    var pal = $('stPal');
    W.list.forEach(function (w) {
      var b = node('button', { class: 'st-pal-btn' });
      b.style.borderColor = w.color;
      var ic = document.createElement('span');
      ic.className = 'material-symbols-rounded st-pal-ic';
      ic.textContent = WIDGET_ICONS[w.id] || 'widgets';
      b.appendChild(ic);
      b.appendChild(document.createTextNode(' ' + w.name));
      b.setAttribute('draggable', 'true');
      b.addEventListener('click', function () { addWidget(w.id); });
      b.addEventListener('dragstart', function (ev) {
        ev.dataTransfer.setData('text/cb-widget', w.id);
        ev.dataTransfer.effectAllowed = 'copy';
      });
      pal.appendChild(b);
    });

    var cv = $('stCanvas');
    cv.addEventListener('dragover', function (ev) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; });
    cv.addEventListener('drop', function (ev) {
      ev.preventDefault();
      var type = ev.dataTransfer.getData('text/cb-widget');
      if (type && W.get(type)) dropWidget(type, ev.clientX, ev.clientY);
    });

    $('stCols').addEventListener('change', function () {
      model.grid.cols = clamp(num(this.value, 12), 1, 24); clampAll(); render(); preview();
    });
    $('stRows').addEventListener('change', function () {
      model.grid.rows = clamp(num(this.value, 20), 1, 40); clampAll(); render(); preview();
    });
    $('stRules').addEventListener('change', function () {
      try { model.rules = JSON.parse(this.value || '[]'); $('stErr').textContent = ''; preview(); }
      catch (e) { $('stErr').textContent = '规则 JSON 解析失败：' + e.message; }
    });
    $('stExample').addEventListener('click', function () {
      model.rules = clone(rt.defaults().rules);
      $('stRules').value = JSON.stringify(model.rules, null, 2);
      $('stErr').textContent = ''; preview();
    });
    $('stFull').addEventListener('click', function () {
      publishCurrent(true);
      if (window.CastboardFullscreen) window.CastboardFullscreen.request();
    });
    $('stSave').addEventListener('click', function () { save(); });
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('castboard:langchange', function () {
      $('stGuideText').textContent = isEn() ? GUIDE_EN : GUIDE_ZH;
      renderProps();
    });
    window.addEventListener('castboard:fonts', function () { if (openFlag) { renderCanvas(); renderProps(); } });
    setInterval(tickPreview, 1000);
  }

  /* ---------- 自动发布 / 保存 ---------- */
  function newId() { return 'L-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6); }
  function publishCurrent(immediate) {
    if (!model) return null;
    if (!currentId) currentId = newId();
    var name = ($('stName') && $('stName').value || '').trim() || '未命名 Layout';
    var doIt = function () {
      store.publish('layout.set', { id: currentId, name: name, json: clone(model) });
      store.publish('layout.bind', { layoutId: currentId, deviceUid: TS.uid });
      var s = $('stSaved');
      if (s) { s.textContent = isEn() ? 'Synced' : '已同步'; s.classList.add('on'); setTimeout(function () { s.classList.remove('on'); }, 1400); }
    };
    clearTimeout(publishTimer);
    if (immediate) doIt(); else publishTimer = setTimeout(doIt, 260);
    return currentId;
  }
  function save() {
    try { model.rules = JSON.parse($('stRules').value || '[]'); }
    catch (e) { $('stErr').textContent = '规则 JSON 解析失败：' + e.message; return; }
    publishCurrent(true);
    var cb = onSave;
    if (cb) cb(($('stName').value || '').trim() || '未命名 Layout', clone(model));
  }

  /* ---------- 布局元素 ---------- */
  function clampAll() {
    var c = cols(), r = rows();
    (model.elements || []).forEach(function (e) {
      e.col = clamp(num(e.col, 0), 0, c - 1); e.row = clamp(num(e.row, 0), 0, r - 1);
      e.colSpan = clamp(num(e.colSpan, 1), 1, c - e.col); e.rowSpan = clamp(num(e.rowSpan, 1), 1, r - e.row);
    });
  }
  function addWidget(type) {
    var w = W.get(type); if (!w) return;
    var e = makeElement(type);
    model.elements.push(e);
    selected = e.id; clampAll(); render(); preview();
  }
  function dropWidget(type, clientX, clientY) {
    var cv = $('stCanvas'); if (!cv) return;
    var rect = cv.getBoundingClientRect();
    var e = makeElement(type);
    e.col = clamp(Math.floor((clientX - rect.left) / (rect.width / cols())), 0, cols() - 1);
    e.row = clamp(Math.floor((clientY - rect.top) / (rect.height / rows())), 0, rows() - 1);
    e.colSpan = clamp(e.colSpan, 1, cols() - e.col);
    e.rowSpan = clamp(e.rowSpan, 1, rows() - e.row);
    model.elements.push(e);
    selected = e.id; clampAll(); render(); preview();
  }
  function makeElement(type) {
    var w = W.get(type);
    var e = clone(w.defaults);
    e.id = type + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
    e.type = type; e.name = w.name;
    e.col = 0; e.row = 0; e.anchor = e.anchor || 'fill'; e.visible = e.visible !== false; e.z = 1;
    return e;
  }
  function place(box, e, c, r) {
    box.style.left = 'calc(' + (e.col / c * 100) + '% + 2px)';
    box.style.top = 'calc(' + (e.row / r * 100) + '% + 2px)';
    box.style.width = 'calc(' + (e.colSpan / c * 100) + '% - 4px)';
    box.style.height = 'calc(' + (e.rowSpan / r * 100) + '% - 4px)';
  }

  /* ---------- 画布内渲染真实控件（实时预览） ---------- */
  function previewCtx() {
    return { now: new Date(), sensors: store.sensors ? store.sensors() : {}, route: null };
  }
  function applyPreviewFont(host, el) {
    var f = F ? F.cssFor(el.font || {}) : (el.font || {});
    host.style.fontFamily = f.family || '';
    host.style.fontWeight = f.weight || '';
    host.style.fontStyle = f.style || '';
    host.style.color = f.color || '';
    if (num(f.size, 0) > 0) host.style.fontSize = num(f.size, 0) + 'px';
  }
  function anchorStyle(a) {
    var v = a || 'fill';
    var ai = /top/.test(v) ? 'flex-start' : (/bottom/.test(v) ? 'flex-end' : 'center');
    var jc = /left/.test(v) ? 'flex-start' : (/right/.test(v) ? 'flex-end' : 'center');
    return { alignItems: ai, justifyContent: jc, textAlign: /left/.test(v) ? 'left' : (/right/.test(v) ? 'right' : 'center') };
  }
  function renderCanvas() {
    var cv = $('stCanvas'); if (!cv) return;
    var c = cols(), r = rows();
    cv.style.setProperty('--st-cols', c);
    cv.style.setProperty('--st-rows', r);
    cv.textContent = '';
    previewNodes = [];
    (model.elements || []).forEach(function (e) {
      var box = node('div', { class: 'st-el' + (selected === e.id ? ' sel' : '') });
      var pv = node('div', { class: 'st-preview' });
      var wnode = W.create(e, previewCtx());
      if (wnode) {
        applyPreviewFont(pv, e);
        var af = anchorStyle(e.anchor);
        pv.style.alignItems = af.alignItems; pv.style.justifyContent = af.justifyContent; pv.style.textAlign = af.textAlign;
        pv.appendChild(wnode);
        previewNodes.push({ el: e, node: wnode });
      }
      box.appendChild(pv);
      box.appendChild(node('span', { class: 'lbl', text: (e.name || e.id) }));
      var handle = node('div', { class: 'st-handle' });
      box.appendChild(handle);
      place(box, e, c, r);
      box.classList.toggle('hidden-el', e.visible === false);
      box.addEventListener('pointerdown', function (ev) { selected = e.id; startDrag(ev, e, 'move', box); });
      handle.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); selected = e.id; startDrag(ev, e, 'resize', box); });
      cv.appendChild(box);
    });
    // 预览字号按格子高度自适应：矮格子（日期/文本）自动缩小，避免溢出到相邻格
    Array.prototype.forEach.call(cv.children, function (box) {
      var pv = box.querySelector('.st-preview');
      if (!pv) return;
      var h = box.clientHeight || 40;
      pv.style.fontSize = clamp(h / 5.2, 7, 14).toFixed(1) + 'px';
    });
    tickPreview();
  }
  function tickPreview() {
    if (!openFlag || !previewNodes.length) return;
    var ctx = previewCtx();
    previewNodes.forEach(function (p) { try { W.update(p.node, p.el, ctx); } catch (e) {} });
  }
  function startDrag(ev, e, mode, box) {
    ev.preventDefault();
    var cv = $('stCanvas');
    var rect = cv.getBoundingClientRect ? cv.getBoundingClientRect() : { width: 540, height: 960 };
    drag = { id: e.id, mode: mode, box: box, sx: ev.clientX, sy: ev.clientY,
      col: num(e.col, 0), row: num(e.row, 0), cs: num(e.colSpan, 1), rs: num(e.rowSpan, 1),
      cellW: rect.width / cols(), cellH: rect.height / rows() };
    box.classList.add('sel', 'snap');
  }
  function onMove(ev) {
    if (!drag) return;
    var e = find(drag.id); if (!e) return;
    var dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
    if (drag.mode === 'move') {
      e.col = clamp(Math.round(drag.col + dx / drag.cellW), 0, cols() - 1);
      e.row = clamp(Math.round(drag.row + dy / drag.cellH), 0, rows() - 1);
    } else {
      e.colSpan = clamp(Math.round(drag.cs + dx / drag.cellW), 1, cols() - e.col);
      e.rowSpan = clamp(Math.round(drag.rs + dy / drag.cellH), 1, rows() - e.row);
    }
    place(drag.box, e, cols(), rows());
  }
  function endDrag() {
    if (!drag) return;
    drag.box.classList.remove('snap'); drag = null; render(); preview();
  }

  /* ---------- 属性面板 ---------- */
  function propInput(label, key, value, type) {
    var wrap = node('div', { class: 'st-prop' });
    wrap.appendChild(node('label', { text: label }));
    var raw = value === undefined ? '' : value;
    var shown = isEn() ? window.CastboardI18n.tr(String(raw)) : String(raw);
    var inp = node('input', { type: type || 'text', value: shown });
    inp.addEventListener('change', function () {
      updateProp(key, this.value === shown ? raw : this.value);
    });
    wrap.appendChild(inp);
    return wrap;
  }
  function propBool(label, key, value) {
    var wrap = node('label', { class: 'st-prop st-switch' });
    var inp = node('input', { type: 'checkbox', checked: !!value });
    inp.className = 'st-switch-input';
    var track = node('span', { class: 'st-switch-track' }, [node('span', { class: 'st-switch-thumb' })]);
    wrap.appendChild(inp);
    wrap.appendChild(track);
    wrap.appendChild(node('span', { class: 'st-switch-label', text: label }));
    inp.addEventListener('change', function () { updateProp(key, this.checked); });
    return wrap;
  }
  function propSelect(label, key, options, value) {
    var wrap = node('div', { class: 'st-prop' });
    wrap.appendChild(node('label', { text: label }));
    var sel = node('select');
    options.forEach(function (o) {
      var v = typeof o === 'string' ? o : o.value;
      var t = typeof o === 'string' ? o : o.label;
      var op = node('option', { value: v, text: t });
      if (v === value) op.selected = true;
      sel.appendChild(op);
    });
    sel.addEventListener('change', function () { updateProp(key, this.value); });
    wrap.appendChild(sel);
    return wrap;
  }
  /** 字体：家族 + 变体，两个下拉；只把稳定 ID 写进 Layout。 */
  function propFont(f) {
    var famId = String(f.family || '');
    var def = F ? F.family(famId) : null;
    var famOpts = [{ value: '', label: isEn() ? 'Default (inherit)' : '默认（继承）' }];
    (F ? F.families() : []).forEach(function (d) {
      famOpts.push({ value: d.id, label: d.name + (d.category ? ' · ' + d.category : '') });
    });
    if (famId && famId.indexOf('cb:') !== 0) {
      famOpts.push({ value: famId, label: famId + (isEn() ? ' (legacy)' : '（旧数据）') });
    }
    var fam = propSelect(isEn() ? 'Font family' : '字体家族', 'font.family', famOpts, famId);

    var varOpts = [];
    if (def) {
      varOpts = F.variants(famId).map(function (v) { return { value: v.id, label: F.label(v) }; });
    } else {
      varOpts = [{ value: '', label: isEn() ? '—' : '—' }];
    }
    var variantBox = propSelect(isEn() ? 'Variant' : '字体变体', 'font.variant', varOpts, String(f.variant || (def ? def.variants[0].id : '')));
    if (!def) variantBox.querySelector('select').disabled = true;
    return [fam, variantBox];
  }
  function updateProp(key, raw) {
    var e = find(selected); if (!e) return;
    var v = NUM_KEYS[key] ? num(raw, 0) : raw;
    if (key === 'visible' || key === 'avoid') v = !!raw;
    if (key.indexOf('font.') === 0) {
      e.font = e.font || {};
      e.font[key.slice(5)] = v;
      // 切换家族时把变体归位到该家族第一个可用变体
      if (key === 'font.family') {
        var d = F ? F.family(v) : null;
        e.font.variant = d && d.variants.length ? d.variants[0].id : '';
        e.font.weight = ''; e.font.style = '';
      }
      if (key === 'font.variant') { e.font.weight = ''; e.font.style = ''; }
    }
    else if (key.indexOf('props.') === 0) { e.props = e.props || {}; e.props[key.slice(6)] = v; }
    else e[key] = v;
    clampAll(); renderCanvas(); renderProps(); preview();
  }
  function renderProps() {
    var box = $('stProps'); if (!box) return;
    box.textContent = '';
    var e = find(selected);
    if (!e) { box.appendChild(node('div', { class: 'muted', text: '从控件库点一个控件，或点画布里的元素' })); return; }
    var w = W.get(e.type);
    box.appendChild(node('div', { class: 'muted', text: '类型：' + (w ? w.name : e.type) + ' · ' + e.id }));
    box.appendChild(propInput('名称', 'name', e.name));
    box.appendChild(propInput('列', 'col', e.col, 'number'));
    box.appendChild(propInput('行', 'row', e.row, 'number'));
    box.appendChild(propInput('占列', 'colSpan', e.colSpan, 'number'));
    box.appendChild(propInput('占行', 'rowSpan', e.rowSpan, 'number'));
    box.appendChild(propSelect('对齐锚点', 'anchor', rt.anchors, e.anchor || 'fill'));
    box.appendChild(propBool('可见', 'visible', e.visible !== false));
    box.appendChild(propInput('层级', 'z', num(e.z, 1), 'number'));

    var f = e.font || {};
    propFont(f).forEach(function (n) { box.appendChild(n); });
    box.appendChild(propInput('字号 px（0=默认）', 'font.size', f.size || 0, 'number'));
    box.appendChild(propInput('颜色', 'font.color', f.color || ''));

    (w && w.props || []).forEach(function (p) {
      var val = (e.props || {})[p.key];
      if (p.type === 'bool') box.appendChild(propBool(p.label, 'props.' + p.key, val));
      else if (p.type === 'multiline') box.appendChild(propInput(p.label, 'props.' + p.key, val || '', 'textarea'));
      else box.appendChild(propInput(p.label, 'props.' + p.key, val || '', 'text'));
    });

    box.appendChild(propBool('参与反射避让', 'avoid', !!e.avoid));
    box.appendChild(propInput('避让强度', 'props.strength', (e.props && e.props.strength) || 1, 'number'));

    var del = node('button', { class: 'btn tiny danger', text: '删除控件' });
    del.addEventListener('click', function () {
      model.elements = (model.elements || []).filter(function (x) { return x.id !== e.id; });
      selected = null; render(); preview();
    });
    box.appendChild(node('div', { class: 'st-actions' }, [del]));
  }
  function render() {
    $('stCols').value = cols(); $('stRows').value = rows();
    $('stRules').value = JSON.stringify(model.rules || [], null, 2);
    renderCanvas(); renderProps();
  }
  function preview() {
    // 画布内已经是真实控件；这里只负责把改动同步给镜子窗口 / LAN 各端
    publishCurrent(false);
  }

  function open(layout, cb) {
    if (!root) build();
    model = clone(layout && layout.json ? layout.json : rt.defaults());
    if (!model.grid) model.grid = { cols: 12, rows: 20, gap: 8 };
    if (!Array.isArray(model.elements)) model.elements = [];
    if (!Array.isArray(model.rules)) model.rules = [];
    onSave = cb || null;
    currentId = (layout && layout.id) || newId();
    selected = model.elements.length ? model.elements[0].id : null;
    $('stName').value = (layout && layout.name) || '';
    $('stErr').textContent = '';
    $('stGuideText').textContent = isEn() ? GUIDE_EN : GUIDE_ZH;
    clampAll(); root.classList.add('on'); openFlag = true;
    render();
    // 首启就发布一次，保证镜子窗口立即有内容
    publishCurrent(true);
  }
  function close() {
    if (!openFlag) return;
    publishCurrent(true);
    root.classList.remove('on'); openFlag = false; onSave = null;
    if (rt && rt.reapply) rt.reapply();
  }

  window.CastboardStudio = {
    open: open, close: close, isOpen: function () { return openFlag; },
    render: function () { if (root) render(); },
    publish: function () { return publishCurrent(true); }
  };
})();
