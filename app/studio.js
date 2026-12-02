/* ============================================================
   Castboard · 制作器（手机主屏式）
   左侧控件库可选/拖入，中间网格吸附画布，右侧改字体/锚点/参数/
   逻辑规则/避让参数。保存为 layout.set，实时预览到镜子。
   ============================================================ */
(function () {
  'use strict';

  var W = window.CastboardWidgets, rt = window.CastboardLayoutRuntime, store = window.CastboardStore;
  var root = null, model = null, selected = null, onSave = null, openFlag = false, drag = null;

  var NUM_KEYS = { col: 1, row: 1, colSpan: 1, rowSpan: 1, z: 1, 'font.size': 1, 'props.strength': 0 };
  var WIDGET_ICONS = {
    clock: 'schedule', date: 'calendar_month', weather: 'cloud', map: 'route',
    text: 'text_fields', radar: 'radar', spacer: 'space_dashboard'
  };

  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function $ (id) { return document.getElementById(id); }
  function find(id) { return (model.elements || []).filter(function (e) { return e.id === id; })[0] || null; }
  function cols() { return clamp(num(model.grid && model.grid.cols, 12), 1, 24); }
  function rows() { return clamp(num(model.grid && model.grid.rows, 20), 1, 40); }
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
        <button id="stFull" class="btn primary">进入全屏</button>
        <button id="stSave" class="btn">保存并同步</button>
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
      b.addEventListener('click', function () { addWidget(w.id); });
      pal.appendChild(b);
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
      if (window.CastboardFullscreen) window.CastboardFullscreen.request();
    });
    $('stSave').addEventListener('click', save);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }

  function clampAll() {
    var c = cols(), r = rows();
    (model.elements || []).forEach(function (e) {
      e.col = clamp(num(e.col, 0), 0, c - 1); e.row = clamp(num(e.row, 0), 0, r - 1);
      e.colSpan = clamp(num(e.colSpan, 1), 1, c - e.col); e.rowSpan = clamp(num(e.rowSpan, 1), 1, r - e.row);
    });
  }
  function addWidget(type) {
    var w = W.get(type);
    var id = type + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
    var e = clone(w.defaults);
    e.id = id; e.type = type; e.name = w.name;
    e.col = 0; e.row = 0; e.anchor = e.anchor || 'fill'; e.visible = e.visible !== false; e.z = 1;
    model.elements.push(e);
    selected = id; clampAll(); render(); preview();
  }
  function place(box, e, c, r) {
    box.style.left = 'calc(' + (e.col / c * 100) + '% + 2px)';
    box.style.top = 'calc(' + (e.row / r * 100) + '% + 2px)';
    box.style.width = 'calc(' + (e.colSpan / c * 100) + '% - 4px)';
    box.style.height = 'calc(' + (e.rowSpan / r * 100) + '% - 4px)';
  }

  function renderCanvas() {
    var cv = $('stCanvas'); if (!cv) return;
    var c = cols(), r = rows();
    cv.style.setProperty('--st-cols', c);
    cv.style.setProperty('--st-rows', r);
    cv.textContent = '';
    (model.elements || []).forEach(function (e) {
      var w = W.get(e.type);
      var box = node('div', { class: 'st-el' + (selected === e.id ? ' sel' : '') });
      box.appendChild(node('span', { class: 'lbl', text: (e.name || e.id) }));
      var handle = node('div', { class: 'st-handle' });
      box.appendChild(handle);
      place(box, e, c, r);
      box.addEventListener('pointerdown', function (ev) { selected = e.id; startDrag(ev, e, 'move', box); });
      handle.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); selected = e.id; startDrag(ev, e, 'resize', box); });
      cv.appendChild(box);
    });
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

  function propInput(label, key, value, type) {
    var wrap = node('div', { class: 'st-prop' });
    wrap.appendChild(node('label', { text: label }));
    // 中文语料值（控件名、城市、天气描述等）在英文界面下也要显示成英文，
    // 但保存时仍写回原始值，避免把布局数据翻译掉。
    var raw = value === undefined ? '' : value;
    var shown = (window.CastboardI18n && window.CastboardI18n.get() === 'en')
      ? window.CastboardI18n.tr(String(raw)) : String(raw);
    var inp = node('input', { type: type || 'text', value: shown });
    inp.__cbRawValue = String(raw);
    inp.addEventListener('change', function () {
      // 用户没真正改动时，写回原始值，避免把翻译后的英文存进布局数据
      updateProp(key, this.value === shown ? raw : this.value);
    });
    wrap.appendChild(inp);
    return wrap;
  }
  function propBool(label, key, value) {
    var wrap = node('div', { class: 'st-prop' });
    wrap.appendChild(node('label', { text: label }));
    var inp = node('input', { type: 'checkbox', checked: !!value });
    inp.addEventListener('change', function () { updateProp(key, this.checked); });
    wrap.appendChild(inp);
    return wrap;
  }
  function propSelect(label, key, options, value) {
    var wrap = node('div', { class: 'st-prop' });
    wrap.appendChild(node('label', { text: label }));
    var sel = node('select');
    options.forEach(function (o) { var op = node('option', { value: o, text: o }); if (o === value) op.selected = true; sel.appendChild(op); });
    sel.addEventListener('change', function () { updateProp(key, this.value); });
    wrap.appendChild(sel);
    return wrap;
  }
  function updateProp(key, raw) {
    var e = find(selected); if (!e) return;
    var v = NUM_KEYS[key] ? num(raw, 0) : raw;
    if (key === 'visible' || key === 'avoid') v = !!raw;
    if (key.indexOf('font.') === 0) { e.font = e.font || {}; e.font[key.slice(5)] = v; }
    else if (key.indexOf('props.') === 0) { e.props = e.props || {}; e.props[key.slice(6)] = v; }
    else e[key] = v;
    clampAll(); renderCanvas(); preview();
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
    box.appendChild(propInput('字体 family', 'font.family', f.family || ''));
    box.appendChild(propInput('字号 px（0=默认）', 'font.size', f.size || 0, 'number'));
    box.appendChild(propInput('字重', 'font.weight', f.weight || ''));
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
  function preview() { if (rt && rt.preview) rt.preview(model); }

  function save() {
    try { model.rules = JSON.parse($('stRules').value || '[]'); }
    catch (e) { $('stErr').textContent = '规则 JSON 解析失败：' + e.message; return; }
    var name = ($('stName').value || '').trim() || '未命名 Layout';
    var cb = onSave; close();
    if (cb) cb(name, clone(model));
  }
  function open(layout, cb) {
    if (!root) build();
    model = clone(layout && layout.json ? layout.json : rt.defaults());
    if (!model.grid) model.grid = { cols: 12, rows: 20, gap: 8 };
    if (!Array.isArray(model.elements)) model.elements = [];
    if (!Array.isArray(model.rules)) model.rules = [];
    onSave = cb || null;
    selected = model.elements.length ? model.elements[0].id : null;
    $('stName').value = (layout && layout.name) || '';
    $('stErr').textContent = '';
    clampAll(); root.classList.add('on'); openFlag = true;
    render(); preview();
  }
  function close() {
    if (!openFlag) return;
    root.classList.remove('on'); openFlag = false; onSave = null;
    if (rt && rt.reapply) rt.reapply();
  }

  window.CastboardStudio = {
    open: open, close: close, isOpen: function () { return openFlag; },
    render: function () { if (root) render(); }
  };
})();
