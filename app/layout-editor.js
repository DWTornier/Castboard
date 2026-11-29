/* ============================================================
   Castboard · 可视化网格 Layout 编辑器
   拖动 = 按网格吸附改 col/row；右下角手柄 = 改 colSpan/rowSpan；
   右侧属性可改字体、对齐锚点、可见性、层级；下方 JSON 编辑状态规则。
   编辑过程实时预览，关闭时恢复真实绑定的 Layout。
   ============================================================ */
(function () {
  'use strict';

  var runtime = window.CastboardLayoutRuntime;
  var root = null, model = null, selected = null, onSave = null, openFlag = false;
  var drag = null, escHandler = null;

  var TYPES = [
    { t: 'clock', n: '时钟' }, { t: 'date', n: '日期' }, { t: 'weather', n: '环境' },
    { t: 'home', n: '住宅' }, { t: 'sys', n: '系统状态' }, { t: 'map', n: '地图' },
    { t: 'timeline', n: '日程' }, { t: 'text', n: '自定义文本' }
  ];
  var NUM_KEYS = { col: 1, row: 1, colSpan: 1, rowSpan: 1, z: 1, 'font.size': 1 };

  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function $ (id) { return document.getElementById(id); }
  function find(id) {
    return (model.elements || []).filter(function (e) { return e.id === id; })[0] || null;
  }
  function cols() { return clamp(num(model.grid && model.grid.cols, 12), 1, 24); }
  function rows() { return clamp(num(model.grid && model.grid.rows, 20), 1, 40); }
  function node(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k === 'onclick') n.addEventListener('click', attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }

  function build() {
    root = document.createElement('div');
    root.id = 'cbGridEditor';
    root.innerHTML = `
      <div class="cge-top">
        <span class="t">网格编辑器</span>
        <input id="cgeName" placeholder="Layout 名称">
        <span class="cb-muted">列</span><input id="cgeCols" type="number" min="1" max="24" value="12">
        <span class="cb-muted">行</span><input id="cgeRows" type="number" min="1" max="40" value="20">
        <span class="sp"></span>
        <button id="cgePreview" class="cb-btn ghost">预览</button>
        <button id="cgeSave" class="cb-btn primary">保存并同步</button>
        <button id="cgeClose" class="cb-btn ghost">关闭</button>
      </div>
      <div class="cge-main">
        <div class="cge-side">
          <h4>添加元素</h4>
          <div class="cge-pal" id="cgePal"></div>
          <h4>元素列表</h4>
          <div class="cge-list" id="cgeList"></div>
        </div>
        <div class="cge-center"><div class="cge-canvas" id="cgeCanvas"></div></div>
        <div class="cge-side right">
          <h4>元素属性</h4>
          <div id="cgeProps"></div>
          <h4 style="margin-top:18px">状态规则 (JSON)</h4>
          <div class="cge-prop"><textarea id="cgeRules" spellcheck="false"></textarea></div>
          <div class="cb-actions">
            <button id="cgeExample" class="cb-btn tiny ghost">插入示例规则</button>
          </div>
          <div class="cge-err" id="cgeErr"></div>
          <div class="cge-hint">when.sensor 对应 sensor.set 事件；forMs 为延时；set 是元素补丁；hideOthers / packOthers:'top' 控制其余元素。</div>
        </div>
      </div>`;
    document.body.appendChild(root);

    var pal = $('cgePal');
    TYPES.forEach(function (t) {
      var b = node('button', { class: 'cb-btn tiny', text: '+ ' + t.n });
      b.addEventListener('click', function () { addElement(t.t, t.n); });
      pal.appendChild(b);
    });

    $('cgeCols').addEventListener('change', function () {
      model.grid.cols = clamp(num(this.value, 12), 1, 24);
      clampAll(); render(); preview();
    });
    $('cgeRows').addEventListener('change', function () {
      model.grid.rows = clamp(num(this.value, 20), 1, 40);
      clampAll(); render(); preview();
    });
    $('cgeRules').addEventListener('change', function () {
      try { model.rules = JSON.parse(this.value || '[]'); $('cgeErr').textContent = ''; preview(); }
      catch (e) { $('cgeErr').textContent = '规则 JSON 解析失败：' + e.message; }
    });
    $('cgeExample').addEventListener('click', function () {
      model.rules = clone(runtime.defaults().rules);
      $('cgeRules').value = JSON.stringify(model.rules, null, 2);
      $('cgeErr').textContent = ''; preview();
    });
    $('cgePreview').addEventListener('click', preview);
    $('cgeClose').addEventListener('click', close);
    $('cgeSave').addEventListener('click', save);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }

  function clampAll() {
    var c = cols(), r = rows();
    (model.elements || []).forEach(function (e) {
      e.col = clamp(num(e.col, 0), 0, c - 1);
      e.row = clamp(num(e.row, 0), 0, r - 1);
      e.colSpan = clamp(num(e.colSpan, 1), 1, c - e.col);
      e.rowSpan = clamp(num(e.rowSpan, 1), 1, r - e.row);
    });
  }
  function addElement(type, name) {
    var id = type + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
    var e = {
      id: id, type: type, name: name, col: 0, row: 0, colSpan: 4, rowSpan: 3,
      anchor: 'fill', visible: true, z: 1, font: {}
    };
    if (type === 'text') e.text = '自定义文本';
    model.elements.push(e);
    selected = id;
    clampAll(); render(); preview();
  }
  function place(box, e, c, r) {
    box.style.left = 'calc(' + (e.col / c * 100) + '% + 2px)';
    box.style.top = 'calc(' + (e.row / r * 100) + '% + 2px)';
    box.style.width = 'calc(' + (e.colSpan / c * 100) + '% - 4px)';
    box.style.height = 'calc(' + (e.rowSpan / r * 100) + '% - 4px)';
  }

  function renderCanvas() {
    var cv = $('cgeCanvas');
    if (!cv) return;
    var c = cols(), r = rows();
    cv.style.setProperty('--cge-cols', c);
    cv.style.setProperty('--cge-rows', r);
    cv.textContent = '';
    (model.elements || []).forEach(function (e) {
      var box = node('div', { class: 'cge-el' + (selected === e.id ? ' sel' : '') });
      box.appendChild(node('span', { class: 'lbl', text: (e.name || e.id) + (e.visible === false ? ' (隐藏)' : '') }));
      var handle = node('div', { class: 'cge-handle' });
      box.appendChild(handle);
      place(box, e, c, r);
      box.addEventListener('pointerdown', function (ev) {
        selected = e.id;
        startDrag(ev, e, 'move', box);
      });
      handle.addEventListener('pointerdown', function (ev) {
        ev.stopPropagation();
        selected = e.id;
        startDrag(ev, e, 'resize', box);
      });
      cv.appendChild(box);
    });
  }
  function startDrag(ev, e, mode, box) {
    ev.preventDefault();
    var cv = $('cgeCanvas');
    var rect = cv.getBoundingClientRect ? cv.getBoundingClientRect() : { width: 540, height: 960 };
    drag = {
      id: e.id, mode: mode, box: box,
      sx: ev.clientX, sy: ev.clientY,
      col: num(e.col, 0), row: num(e.row, 0),
      cs: num(e.colSpan, 1), rs: num(e.rowSpan, 1),
      cellW: rect.width / cols(), cellH: rect.height / rows()
    };
    box.classList.add('sel', 'snapping');
    renderList(); renderProps();
  }
  function onMove(ev) {
    if (!drag) return;
    var e = find(drag.id);
    if (!e) return;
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
    drag.box.classList.remove('snapping');
    drag = null;
    render(); preview();
  }

  function renderList() {
    var box = $('cgeList');
    if (!box) return;
    box.textContent = '';
    (model.elements || []).forEach(function (e) {
      var b = node('button', {
        class: 'cb-btn tiny ' + (selected === e.id ? 'primary' : 'ghost'),
        text: (e.name || e.id) + ' · ' + e.type
      });
      b.addEventListener('click', function () { selected = e.id; render(); });
      box.appendChild(b);
    });
  }
  function propInput(label, key, value, type) {
    var wrap = node('div', { class: 'cge-prop' });
    wrap.appendChild(node('label', { text: label }));
    var inp = node('input', { type: type || 'text', value: value === undefined ? '' : value });
    inp.addEventListener('change', function () { updateProp(key, this.value); });
    wrap.appendChild(inp);
    return wrap;
  }
  function propSelect(label, key, options, value) {
    var wrap = node('div', { class: 'cge-prop' });
    wrap.appendChild(node('label', { text: label }));
    var sel = node('select');
    options.forEach(function (o) {
      var op = node('option', { value: o, text: o });
      if (o === value) op.selected = true;
      sel.appendChild(op);
    });
    sel.addEventListener('change', function () { updateProp(key, this.value); });
    wrap.appendChild(sel);
    return wrap;
  }
  function updateProp(key, raw) {
    var e = find(selected);
    if (!e) return;
    var v = NUM_KEYS[key] ? num(raw, 0) : raw;
    if (key === 'visible') v = raw === true || raw === 'true' || raw === 'on';
    if (key.indexOf('font.') === 0) {
      e.font = e.font || {};
      e.font[key.slice(5)] = v;
    } else e[key] = v;
    clampAll(); renderCanvas(); renderList(); preview();
  }
  function renderProps() {
    var box = $('cgeProps');
    if (!box) return;
    box.textContent = '';
    var e = find(selected);
    if (!e) { box.appendChild(node('div', { class: 'cb-muted', text: '从左侧或画布选择一个元素' })); return; }
    box.appendChild(node('div', { class: 'cb-muted', text: 'ID: ' + e.id + ' · 类型: ' + e.type }));
    box.appendChild(propInput('名称', 'name', e.name));
    box.appendChild(propInput('列 col', 'col', e.col, 'number'));
    box.appendChild(propInput('行 row', 'row', e.row, 'number'));
    box.appendChild(propInput('占列 colSpan', 'colSpan', e.colSpan, 'number'));
    box.appendChild(propInput('占行 rowSpan', 'rowSpan', e.rowSpan, 'number'));
    box.appendChild(propSelect('对齐锚点', 'anchor', runtime.anchors, e.anchor || 'fill'));
    box.appendChild(propSelect('可见', 'visible', ['true', 'false'], String(e.visible !== false)));
    box.appendChild(propInput('层级 z', 'z', num(e.z, 1), 'number'));
    var f = e.font || {};
    box.appendChild(propInput('字体 family', 'font.family', f.family || ''));
    box.appendChild(propInput('字号 px（0 = 用原设计）', 'font.size', f.size || 0, 'number'));
    box.appendChild(propInput('字重', 'font.weight', f.weight || ''));
    box.appendChild(propInput('颜色', 'font.color', f.color || ''));
    if (e.type === 'text') box.appendChild(propInput('文本内容', 'text', e.text || ''));
    var del = node('button', { class: 'cb-btn tiny danger', text: '删除元素' });
    del.addEventListener('click', function () {
      model.elements = (model.elements || []).filter(function (x) { return x.id !== e.id; });
      selected = null; render(); preview();
    });
    box.appendChild(node('div', { class: 'cb-actions' }, [del]));
  }
  function render() {
    $('cgeCols').value = cols();
    $('cgeRows').value = rows();
    $('cgeRules').value = JSON.stringify(model.rules || [], null, 2);
    renderCanvas(); renderList(); renderProps();
  }
  function preview() { if (runtime && runtime.preview) runtime.preview(model); }

  function save() {
    try { model.rules = JSON.parse($('cgeRules').value || '[]'); }
    catch (e) { $('cgeErr').textContent = '规则 JSON 解析失败：' + e.message; return; }
    if (!Array.isArray(model.rules)) { $('cgeErr').textContent = '规则必须是数组'; return; }
    var name = ($('cgeName').value || '').trim() || '未命名 Layout';
    var cb = onSave;
    close();
    if (cb) cb(name, clone(model));
  }

  function open(layout, cb) {
    if (!root) build();
    model = clone(layout && layout.json ? layout.json : runtime.defaults());
    if (!model.grid) model.grid = { cols: 12, rows: 20, gap: 8 };
    if (!Array.isArray(model.elements)) model.elements = [];
    if (!Array.isArray(model.rules)) model.rules = [];
    onSave = cb || null;
    selected = model.elements.length ? model.elements[0].id : null;
    $('cgeName').value = (layout && layout.name) || '';
    $('cgeErr').textContent = '';
    clampAll();
    root.classList.add('on');
    openFlag = true;
    escHandler = function (ev) { if (ev.key === 'Escape') close(); };
    window.addEventListener('keydown', escHandler);
    render(); preview();
  }
  function close() {
    if (!openFlag) return;
    root.classList.remove('on');
    if (escHandler) { window.removeEventListener('keydown', escHandler); escHandler = null; }
    openFlag = false;
    onSave = null;
    if (runtime && runtime.reapply) runtime.reapply();
  }

  window.CastboardLayoutEditor = {
    open: open, close: close,
    isOpen: function () { return openFlag; }
  };
})();
