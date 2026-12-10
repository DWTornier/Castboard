/* ============================================================
   Castboard · 制作器（手机主屏式）
   画布分两层：
     · 模拟层（.st-sim）：独立 runtime 实例渲染整块 1080×1920 舞台，
       整体缩小显示；字体/间距/锚点与全屏展示完全一致（cqw 相对舞台）。
     · UI 层（.st-ui）：点阵网格 + 控件边界 + 选中高亮 + 拖拽/缩放手柄。
   舞台尺寸固定，缩放由用户控制（滚轮 / 底部缩放条），不随窗口大小变化。

   Layout 与设备解耦：Layout 是存到程序目录 layouts/ 的 .json 文件，
   通过顶部「打开 / 新建 / 保存 / 另存为」管理；打开的文件作为标签页显示。
   不再自动绑定到任何设备；「进入全屏」只是把当前文件发布给本机展示。
   ============================================================ */
(function () {
  'use strict';

  var W = window.CastboardWidgets, rt = window.CastboardLayoutRuntime, store = window.CastboardStore;
  var TS = window.TornierService || { uid: 'v-local' };
  var F = window.CastboardFonts;
  var root = null, model = null, selected = null, openFlag = false, drag = null, onSave = null;
  var simRt = null, simEl = null, uiEl = null, wrapEl = null, simOpts = null;
  var previewRules = false, lastVp = { w: 0, h: 0 };
  var zoom = 0.4, zoomTimer = 0;
  var ZOOM_MIN = 0.08, ZOOM_MAX = 1.5;

  // 标签页：每个打开的文件
  var tabs = [];        // [{ id, name, fileName|null, model, dirty }]
  var activeTabId = null;

  var NUM_KEYS = { col: 1, row: 1, colSpan: 1, rowSpan: 1, z: 1, 'font.size': 1, 'props.strength': 0 };
  var GUIDE_ZH = '从控件库点控件加入画布，拖到位置、拉右下角改大小；右侧改属性。改动只保存在本地文件里，点「进入全屏」查看展示效果（Esc 返回）。';
  var GUIDE_EN = 'Click a widget to add it, drag to move, pull the bottom-right corner to resize. Changes live in a local file — hit Enter Fullscreen to preview (Esc to return).';

  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function $ (id) { return document.getElementById(id); }
  function find(id) { return (model.elements || []).filter(function (e) { return e.id === id; })[0] || null; }
  function cols() { return clamp(num(model.grid && model.grid.cols, 12), 1, 24); }
  function rows() { return clamp(num(model.grid && model.grid.rows, 20), 1, 40); }
  function gap() { return clamp(num(model.grid && model.grid.gap, 8), 0, 40); }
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
    (kids || []).forEach(function (c) {
      if (c == null) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }
  function icon(name) { return node('span', { class: 'material-symbols-rounded', text: name }); }

  function build() {
    root = document.createElement('div');
    root.id = 'cbStudio';
    root.innerHTML = `
      <div class="st-filebar">
        <button id="stNew" class="ficn" data-tip="新建"><span class="material-symbols-rounded">note_add</span></button>
        <button id="stOpen" class="ficn" data-tip="打开"><span class="material-symbols-rounded">folder_open</span></button>
        <button id="stSave" class="ficn" data-tip="保存"><span class="material-symbols-rounded">save</span></button>
        <button id="stSaveAs" class="ficn" data-tip="另存为"><span class="material-symbols-rounded">save_as</span></button>
        <div class="st-tabs" id="stTabs"></div>
        <span class="st-file-err" id="stFileErr"></span>
      </div>
      <div class="st-top">
        <span class="t">制作器</span>
        <span class="cap">列</span><input id="stCols" type="number" min="1" max="24" value="12">
        <span class="cap">行</span><input id="stRows" type="number" min="1" max="40" value="20">
        <span class="sp"></span>
        <span id="stSaved" class="st-saved"></span>
        <button id="stFull" class="btn primary">进入全屏</button>
      </div>
      <div class="st-guide" id="stGuide">
        <span class="material-symbols-rounded">touch_app</span>
        <span id="stGuideText">${GUIDE_ZH}</span>
      </div>
      <div class="st-rulebar" id="stRuleBar">
        <span class="material-symbols-rounded">rule</span>
        <span id="stRuleText"></span>
        <span class="sp"></span>
        <label class="st-rule-toggle"><input type="checkbox" id="stPreviewRules"> 预览规则效果</label>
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
      </div>
      <div class="st-zoom-bar">
        <button id="stZoomOut" class="zbtn"><span class="material-symbols-rounded">remove</span></button>
        <input id="stZoomRange" type="range" min="8" max="150" step="1" value="40">
        <button id="stZoomIn" class="zbtn"><span class="material-symbols-rounded">add</span></button>
        <span class="st-zoom-val" id="stZoomVal">40%</span>
      </div>`;
    (document.getElementById('stHost') || document.getElementById('pane-studio') || document.body).appendChild(root);

    var pal = $('stPal');
    W.list.forEach(function (w) {
      var b = node('button', { class: 'st-pal-btn' });
      b.style.borderColor = w.tint || 'transparent';
      var ic = document.createElement('span');
      ic.className = 'material-symbols-rounded st-pal-ic';
      ic.textContent = w.icon || 'widgets';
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
    wrapEl = node('div', { class: 'st-stage-wrap' });
    simEl = node('div', { class: 'st-sim' });
    uiEl = node('div', { class: 'st-ui' });
    wrapEl.appendChild(simEl);
    wrapEl.appendChild(uiEl);
    cv.appendChild(wrapEl);
    simOpts = { seedTarget: simEl, skipRules: true };
    simRt = rt.create(simEl, simOpts);

    cv.addEventListener('dragover', function (ev) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; });
    cv.addEventListener('drop', function (ev) {
      ev.preventDefault();
      var type = ev.dataTransfer.getData('text/cb-widget');
      if (type && W.get(type)) dropWidget(type, ev.clientX, ev.clientY);
    });

    // 缩放：滚轮（朝鼠标位置）+ 底部条
    cv.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var factor = ev.deltaY < 0 ? 1.1 : (1 / 1.1);
      zoomAt(ev.clientX, ev.clientY, factor);
    }, { passive: false });
    $('stZoomIn').addEventListener('click', function () { zoomBy(1.1); });
    $('stZoomOut').addEventListener('click', function () { zoomBy(1 / 1.1); });
    $('stZoomRange').addEventListener('input', function () {
      setZoom(num(this.value, 40) / 100, null, null);
    });

    // 右键（或中键）拖动平移视图。用 pointer 事件 + 指针捕获：
    // 控件上的左键 pointerdown 会 preventDefault，若这里用 mousedown 会被吞掉。
    cv.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    cv.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 2 && ev.button !== 1) return;
      ev.preventDefault();
      panning = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, px: pan.x, py: pan.y };
      try { cv.setPointerCapture(ev.pointerId); } catch (e) { }
      cv.classList.add('st-panning');
    });
    cv.addEventListener('pointermove', function (ev) {
      if (!panning || ev.pointerId !== panning.id) return;
      pan.x = panning.px + (ev.clientX - panning.sx);
      pan.y = panning.py + (ev.clientY - panning.sy);
      applyZoom();
    });
    function endPan(ev) {
      if (!panning || (ev && ev.pointerId !== panning.id)) return;
      try { cv.releasePointerCapture(panning.id); } catch (e) { }
      panning = null;
      cv.classList.remove('st-panning');
    }
    cv.addEventListener('pointerup', endPan);
    cv.addEventListener('pointercancel', endPan);
    cv.addEventListener('lostpointercapture', endPan);
    // 预览规则开关：打开时模拟层按当前传感器应用规则（与全屏完全一致），此时禁止拖动
    $('stPreviewRules').addEventListener('change', function () {
      previewRules = this.checked;
      simOpts.skipRules = !previewRules;
      renderSim(); renderCanvas(); renderRuleBar();
    });

    $('stCols').addEventListener('change', function () {
      model.grid.cols = clamp(num(this.value, 12), 1, 24); clampAll(); render(); markDirty();
    });
    $('stRows').addEventListener('change', function () {
      model.grid.rows = clamp(num(this.value, 20), 1, 40); clampAll(); render(); markDirty();
    });
    $('stRules').addEventListener('change', function () {
      try { model.rules = JSON.parse(this.value || '[]'); $('stErr').textContent = ''; renderSim(); renderCanvas(); markDirty(); }
      catch (e) { $('stErr').textContent = '规则 JSON 解析失败：' + e.message; }
    });
    $('stExample').addEventListener('click', function () {
      model.rules = (model.rules || []).concat(clone(rt.exampleRules()));
      $('stRules').value = JSON.stringify(model.rules, null, 2);
      $('stErr').textContent = ''; renderSim(); renderCanvas(); markDirty();
    });
    $('stFull').addEventListener('click', function () { publishCurrent(true); enterFullscreen(); });
    $('stNew').addEventListener('click', newLayout);
    $('stOpen').addEventListener('click', openDialog);
    $('stSave').addEventListener('click', function () { saveFile(false); });
    $('stSaveAs').addEventListener('click', function () { saveFile(true); });

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('castboard:langchange', function () {
      $('stGuideText').textContent = isEn() ? GUIDE_EN : GUIDE_ZH;
      renderProps(); renderTabs();
    });
    window.addEventListener('castboard:fonts', function () { if (openFlag) { renderSim(); renderProps(); } });
    // 视口尺寸变化时：保持视口中心下的舞台点不动（不重置用户的缩放/平移）
    window.addEventListener('resize', function () {
      if (!openFlag) return;
      var v = $('stCanvas'); if (!v) return;
      var w = v.clientWidth, h = v.clientHeight;
      if (lastVp.w && lastVp.h) { pan.x += (w - lastVp.w) / 2; pan.y += (h - lastVp.h) / 2; applyZoom(); }
      lastVp = { w: w, h: h };
    });
    // 传感器变化：更新「规则生效」提示；预览规则时同步刷新模拟层
    window.addEventListener('castboard:change', function () {
      if (!openFlag) return;
      if (previewRules) { renderSim(); renderCanvas(); }
      renderRuleBar();
    });
    setInterval(function () { if (openFlag && simRt) simRt.tick(); }, 1000);
  }

  /* 规则提示条：当前传感器下有哪些规则会在全屏里生效 */
  function renderRuleBar() {
    var bar = $('stRuleBar'); if (!bar || !model) return;
    var ev = rt.evaluate(model, store.sensors ? store.sensors() : {}, false);
    var active = ev.activeRules || [];
    bar.classList.toggle('on', active.length > 0 || previewRules);
    $('stRuleText').textContent = active.length
      ? (isEn() ? 'Active rules in fullscreen: ' : '全屏中正在生效的规则：') + active.join(', ') +
        (previewRules ? '' : (isEn() ? ' — the fullscreen view differs from this canvas.' : '（全屏会被规则改写，与此画布不同）'))
      : (isEn() ? 'No rule is active right now.' : '当前没有规则生效。');
  }

  /* ---------- 文件：标签页 + 读写 layouts/ ---------- */
  function tab() { return tabs.filter(function (t) { return t.id === activeTabId; })[0] || null; }
  function api(dir) { return '/api/layouts' + (dir ? '/' + encodeURIComponent(dir) : ''); }

  function newLayout() {
    addTab({ name: '未命名 Layout', fileName: null, model: clone(rt.defaults()) });
    renderTabs(); render();
  }
  /* 打开任何布局时统一规整：补齐 grid/elements/rules，剔除旧版默认规则，迁移旧控件类型 */
  function normalize(m) {
    m = m || {};
    if (!m.grid) m.grid = { cols: 12, rows: 20, gap: 8 };
    if (!Array.isArray(m.elements)) m.elements = [];
    m.rules = rt.cleanRules(m.rules);
    m.elements.forEach(function (e) { if (W.migrate) e.type = W.migrate(e.type); if (!e.props) e.props = {}; });
    return m;
  }
  function addTab(o) {
    var id = 'tab-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    o.model = normalize(o.model);
    tabs.push({ id: id, name: o.name, fileName: o.fileName || null, model: o.model, dirty: false });
    activeTabId = id;
    model = o.model;
    selected = null;
  }
  /* CefSharp 不支持 window.prompt/confirm，用自制对话框替代。 */
  function dialogPrompt(title, placeholder, defaultValue) {
    return new Promise(function (resolve) {
      var overlay = node('div', { class: 'dv-overlay' });
      var dlg = node('div', { class: 'dv-dialog st-dialog' });
      dlg.style.width = 'min(420px, 92vw)';
      var head = node('div', { class: 'st-set-head' }, [icon('drive_file_rename_outline'), node('span', null, [title])]);
      var x = node('button', { class: 'icn st-set-close' }, [icon('close')]);
      x.addEventListener('click', function () { overlay.remove(); resolve(null); });
      head.appendChild(x);
      dlg.appendChild(head);
      var body = node('div', { class: 'st-set-body' });
      var inp = node('input', { type: 'text', placeholder: placeholder || '' });
      inp.value = defaultValue || '';
      inp.style.width = '100%';
      body.appendChild(inp);
      dlg.appendChild(body);
      var foot = node('div', { class: 'st-set-foot' });
      var ok = node('button', { class: 'btn primary', text: isEn() ? 'OK' : '确定' });
      var cancel = node('button', { class: 'btn', text: isEn() ? 'Cancel' : '取消' });
      function done(v) { overlay.remove(); resolve(v); }
      ok.addEventListener('click', function () { done(inp.value); });
      cancel.addEventListener('click', function () { done(null); });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') done(inp.value); if (e.key === 'Escape') done(null); });
      foot.appendChild(cancel); foot.appendChild(ok);
      dlg.appendChild(foot);
      overlay.appendChild(dlg);
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) done(null); });
      document.body.appendChild(overlay);
      setTimeout(function () { inp.focus(); inp.select(); }, 30);
    });
  }
  function dialogConfirm(message) {
    return new Promise(function (resolve) {
      var overlay = node('div', { class: 'dv-overlay' });
      var dlg = node('div', { class: 'dv-dialog st-dialog' });
      dlg.style.width = 'min(420px, 92vw)';
      var body = node('div', { class: 'st-set-body' }, [node('div', { class: 'st-font-preview', text: message })]);
      dlg.appendChild(body);
      var foot = node('div', { class: 'st-set-foot' });
      var ok = node('button', { class: 'btn primary', text: isEn() ? 'OK' : '确定' });
      var cancel = node('button', { class: 'btn', text: isEn() ? 'Cancel' : '取消' });
      ok.addEventListener('click', function () { overlay.remove(); resolve(true); });
      cancel.addEventListener('click', function () { overlay.remove(); resolve(false); });
      foot.appendChild(cancel); foot.appendChild(ok);
      dlg.appendChild(foot);
      overlay.appendChild(dlg);
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) { overlay.remove(); resolve(false); } });
      document.body.appendChild(overlay);
      ok.focus();
    });
  }
  function dialogChoice(title, items, makeLabel) {
    // items: [{ name, ... }]，返回选中的 name 或 null
    return new Promise(function (resolve) {
      var overlay = node('div', { class: 'dv-overlay' });
      var dlg = node('div', { class: 'dv-dialog st-dialog' });
      dlg.style.width = 'min(520px, 92vw)';
      var head = node('div', { class: 'st-set-head' }, [icon('folder_open'), node('span', null, [title])]);
      var x = node('button', { class: 'icn st-set-close' }, [icon('close')]);
      x.addEventListener('click', function () { overlay.remove(); resolve(null); });
      head.appendChild(x);
      dlg.appendChild(head);
      var body = node('div', { class: 'st-set-body' });
      var list = node('div', { class: 'st-pal' });
      items.forEach(function (it) {
        var b = node('button', { class: 'st-pal-btn' }, [node('span', null, [makeLabel(it)])]);
        b.style.borderColor = 'transparent';
        b.addEventListener('click', function () { overlay.remove(); resolve(it.name); });
        list.appendChild(b);
      });
      body.appendChild(list);
      dlg.appendChild(body);
      overlay.appendChild(dlg);
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) { overlay.remove(); resolve(null); } });
      document.body.appendChild(overlay);
    });
  }

  function closeTab(id) {
    var i = tabs.map(function (t) { return t.id; }).indexOf(id);
    if (i < 0) return;
    var t = tabs[i];
    if (t.dirty) {
      dialogConfirm((isEn() ? 'Discard unsaved changes to ' : '丢弃未保存的改动：') + t.name + '?')
        .then(function (yes) { if (yes) doClose(i, id); });
      return;
    }
    doClose(i, id);
  }
  function doClose(i, id) {
    tabs.splice(i, 1);
    if (!tabs.length) { addTab({ name: '未命名 Layout', fileName: null, model: clone(rt.defaults()) }); }
    if (activeTabId === id) { activeTabId = tabs[Math.max(0, i - 1)].id; model = tab().model; }
    renderTabs(); render();
  }
  function activateTab(id) {
    var t = tab();
    if (t) { t.model = model; }
    activeTabId = id;
    model = tab().model;
    selected = null;
    renderTabs(); render();
  }
  function markDirty() {
    var t = tab(); if (t) { t.dirty = true; t.name = currentName(); t.model = model; }
    renderTabs();
  }
  function currentName() {
    var t = tab();
    return (t && t.name) || '未命名 Layout';
  }

  function renderTabs() {
    var box = $('stTabs'); if (!box) return;
    box.textContent = '';
    tabs.forEach(function (t) {
      var b = node('div', { class: 'st-tab' + (t.id === activeTabId ? ' on' : '') });
      b.appendChild(node('span', { class: 'st-tab-name', text: t.name }));
      if (t.dirty) b.appendChild(node('span', { class: 'st-tab-dirty', text: '●' }));
      var x = node('span', { class: 'st-tab-x', text: '×' });
      x.addEventListener('click', function (ev) { ev.stopPropagation(); closeTab(t.id); });
      b.appendChild(x);
      b.addEventListener('click', function () { activateTab(t.id); });
      box.appendChild(b);
    });
  }

  function fileApi(method, rel, body) {
    return fetch(api(rel), {
      method: method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined
    }).then(function (r) { return r.ok ? r.json() : r.json().then(function (j) { throw new Error(j.error || r.status); }); });
  }

  function listFiles() { return fileApi('GET', ''); }
  function readFile(name) { return fileApi('GET', name); }
  function writeFile(name, json) { return fileApi('PUT', name, json); }

  function saveFile(as) {
    try { model.rules = JSON.parse($('stRules').value || '[]'); }
    catch (e) { $('stErr').textContent = '规则 JSON 解析失败：' + e.message; return; }
    var t = tab();
    var fileName = as ? null : t.fileName;
    var doSave = function (name) {
      var json = clone(model);
      // 布局名跟随文件名（去掉 .json）；文件名才是 Layout 的正式标识
      json.name = name.replace(/\.json$/, '');
      writeFile(name, json).then(function (r) {
        t.fileName = r.name; t.name = json.name; t.dirty = false;
        fileErr('');
        var s = $('stSaved');
        if (s) { s.textContent = isEn() ? 'Saved' : '已保存'; s.classList.add('on'); setTimeout(function () { s.classList.remove('on'); }, 1400); }
        renderTabs();
      }).catch(function (e) { fileErr(e.message); });
    };
    if (fileName) { doSave(fileName); return; }
    var base = (t && t.name) || 'Layout';
    var name = base.replace(/[\\/:*?"<>|]/g, '') + '.json';
    dialogPrompt(isEn() ? 'Save as — file name' : '另存为 — 文件名', 'name.json', name)
      .then(function (r) {
        if (!r) return;
        r = r.trim().replace(/[\\/:*?"<>|]/g, '');
        if (!r) return;
        doSave(r.endsWith('.json') ? r : r + '.json');
      });
  }

  function openDialog() {
    listFiles().then(function (res) {
      var files = (res && res.files) || [];
      if (!files.length) { fileErr(isEn() ? 'No layouts yet — New then Save As.' : '还没有布局文件 —— 先新建再另存为。'); return; }
      dialogChoice(isEn() ? 'Open layout' : '打开布局', files, function (f) {
        return f.name.replace(/\.json$/, '') + '  ·  ' + Math.round(f.size / 1024) + ' KB';
      }).then(function (name) {
        if (!name) return;
        readFile(name).then(function (json) {
          var m = json && json.elements ? json : (json && json.json ? json.json : null);
          if (!m) { fileErr('Invalid layout'); return; }
          addTab({ name: (json.name || name.replace(/\.json$/, '')), fileName: name, model: m });
          renderTabs(); render();
          fileErr('');
        }).catch(function (e) { fileErr(e.message); });
      });
    }).catch(function (e) { fileErr(e.message); });
  }

  function fileErr(msg) {
    var e = $('stFileErr'); if (e) e.textContent = msg || '';
  }

  /* ---------- 进入全屏：把当前文件发布给本机展示，不解耦绑定 ---------- */
  function enterFullscreen() {
    if (window.CastboardFullscreen) window.CastboardFullscreen.request(TS.uid);
  }
  function publishCurrent(immediate) {
    if (!model) return;
    var doIt = function () {
      store.publish('layout.set', { id: '__preview__', name: currentName(), json: clone(model) });
      store.publish('layout.bind', { layoutId: '__preview__', deviceUid: TS.uid });
    };
    clearTimeout(zoomTimer);
    if (immediate) doIt(); else zoomTimer = setTimeout(doIt, 260);
  }

  /* ---------- 布局元素 ---------- */
  function clampAll() {
    var c = cols(), r = rows();
    (model.elements || []).forEach(function (e) {
      e.col = clamp(num(e.col, 0), 0, c - 1); e.row = clamp(num(e.row, 0), 0, r - 1);
      e.colSpan = clamp(num(e.colSpan, 1), 1, c - e.col); e.rowSpan = clamp(num(e.rowSpan, 1), 1, r - e.row);
    });
  }
  /* 像桌面放 widget 一样：从左上开始逐格找第一个放得下的空位；放不下再逐步缩小，最后才退回 0,0 */
  function findFreeSlot(cs, rs) {
    var C = cols(), R = rows(), occ = [];
    for (var y = 0; y < R; y++) { occ.push([]); for (var x = 0; x < C; x++) occ[y].push(false); }
    (model.elements || []).forEach(function (o) {
      if (o.visible === false) return;
      for (var y = o.row; y < Math.min(R, o.row + o.rowSpan); y++)
        for (var x = o.col; x < Math.min(C, o.col + o.colSpan); x++) occ[y][x] = true;
    });
    function fits(cx, cy, w, h) {
      if (cx + w > C || cy + h > R) return false;
      for (var y = cy; y < cy + h; y++) for (var x = cx; x < cx + w; x++) if (occ[y][x]) return false;
      return true;
    }
    for (var w = cs, h = rs; w >= 1 && h >= 1; w = Math.max(1, w - 1), h = Math.max(1, h - 1)) {
      for (var y = 0; y < R; y++) for (var x = 0; x < C; x++) if (fits(x, y, w, h)) return { col: x, row: y, colSpan: w, rowSpan: h };
      if (w === 1 && h === 1) break;
    }
    return null;
  }
  function addWidget(type) {
    var w = W.get(type); if (!w) return;
    var e = makeElement(type);
    var slot = findFreeSlot(e.colSpan, e.rowSpan);
    if (slot) { e.col = slot.col; e.row = slot.row; e.colSpan = slot.colSpan; e.rowSpan = slot.rowSpan; }
    model.elements.push(e);
    selected = e.id; clampAll(); render(); markDirty();
  }
  /* 屏幕坐标 → 舞台坐标（1080×1920），与 pan/zoom 严格互逆 */
  function toStage(clientX, clientY) {
    var r = $('stCanvas').getBoundingClientRect();
    return { x: (clientX - r.left - pan.x) / zoom, y: (clientY - r.top - pan.y) / zoom };
  }
  function cellSize() {
    var g = gap();
    return { w: (rt.STAGE_W - g * 2) / cols(), h: (rt.STAGE_H - g * 2) / rows(), g: g };
  }
  function dropWidget(type, clientX, clientY) {
    var cv = $('stCanvas'); if (!cv) return;
    var p = toStage(clientX, clientY), c = cellSize();
    var e = makeElement(type);
    e.col = clamp(Math.floor((p.x - c.g) / c.w), 0, cols() - 1);
    e.row = clamp(Math.floor((p.y - c.g) / c.h), 0, rows() - 1);
    e.colSpan = clamp(e.colSpan, 1, cols() - e.col);
    e.rowSpan = clamp(e.rowSpan, 1, rows() - e.row);
    model.elements.push(e);
    selected = e.id; clampAll(); render(); markDirty();
  }
  function makeElement(type) {
    var w = W.get(type);
    var e = { type: type, name: w.name, anchor: 'fill', visible: true, z: 1, font: {}, props: {} };
    // 默认尺寸 + 默认 props 都来自描述符（AppWidgetProviderInfo 的元数据）
    e.colSpan = w.defaultSize ? w.defaultSize[0] : 4;
    e.rowSpan = w.defaultSize ? w.defaultSize[1] : 3;
    e.col = 0; e.row = 0;
    (w.props || []).forEach(function (p) { if (p.default !== undefined) e.props[p.key] = p.default; });
    e.id = type + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
    return e;
  }

  /* ---------- 缩放 / 平移（pan-zoom 模型，锚点精确） ---------- */
  var pan = { x: 0, y: 0 }, panning = null;

  function applyZoom() {
    // 舞台整体：先平移再缩放；transform-origin 固定 0 0
    if (wrapEl) {
      wrapEl.style.transform = 'translate(' + pan.x + 'px,' + pan.y + 'px) scale(' + zoom.toFixed(5) + ')';
      wrapEl.style.transformOrigin = '0 0';
    }
    var range = $('stZoomRange'); if (range) range.value = String(Math.round(zoom * 100));
    var val = $('stZoomVal'); if (val) val.textContent = Math.round(zoom * 100) + '%';
  }
  function setZoom(z, cx, cy) {
    var old = zoom;
    zoom = clamp(z, ZOOM_MIN, ZOOM_MAX);
    if (zoom === old) { applyZoom(); return; }
    // 锚点：保持鼠标下的舞台点不动。pan 定义在 st-center 内容坐标，
    // 因此把屏幕坐标 (cx,cy) 减去 st-center 的屏幕偏移，转成内容坐标。
    if (cx != null && cy != null) {
      var vp = $('stCanvas');
      var ox = 0, oy = 0;
      if (vp) { var cr = vp.getBoundingClientRect(); ox = cr.left; oy = cr.top; }
      var px = cx - ox, py = cy - oy;                          // 内容坐标
      var sx = (px - pan.x) / old, sy = (py - pan.y) / old;    // 鼠标下的舞台点
      pan.x = px - sx * zoom;                                   // 缩放后仍在该内容点
      pan.y = py - sy * zoom;
    }
    applyZoom();
  }
  function zoomAt(cx, cy, factor) { setZoom(zoom * factor, cx, cy); }
  function zoomBy(factor) {
    var center = root.querySelector('.st-center');
    if (!center) { setZoom(zoom * factor, null, null); return; }
    // 以视口中心为锚点：传内容坐标（screen - center偏移）
    var r = center.getBoundingClientRect();
    setZoom(zoom * factor, r.left + r.width / 2, r.top + r.height / 2);
  }
  // 让舞台在 st-center 视口内居中（pan 相对 st-center 内容原点，不含屏幕偏移）
  function centerStage() {
    var v = $('stCanvas');
    if (!v) return;
    pan.x = v.clientWidth / 2 - (rt.STAGE_W * zoom) / 2;
    pan.y = v.clientHeight / 2 - (rt.STAGE_H * zoom) / 2;
    lastVp = { w: v.clientWidth, h: v.clientHeight };
    applyZoom();
  }
  // 首次打开时，自动缩放让整块舞台适配可视区（四周留 24px），能看到全貌
  function fitStage() {
    var v = $('stCanvas');
    if (!v || !v.clientWidth || !v.clientHeight) return;
    var s = Math.min((v.clientWidth - 48) / rt.STAGE_W, (v.clientHeight - 48) / rt.STAGE_H);
    zoom = clamp(s, ZOOM_MIN, ZOOM_MAX);
    centerStage();
  }

  /* ---------- 模拟层 ---------- */
  function renderSim() {
    if (!simRt || !model) return;
    simRt.apply(model, store.sensors ? store.sensors() : {});
    applyZoom();
  }

  /* ---------- UI 层：边界 + 拖拽 ---------- */
  function renderCanvas() {
    var cv = $('stCanvas'); if (!cv || !uiEl) return;
    // 点阵与 boxFor 同一几何：点落在网格线交点 (gap + k·格宽, gap + k·格高)。
    // radial-gradient 的点画在平铺块中心，所以平铺起点要再往回挪半格。
    var c = cellSize();
    uiEl.style.backgroundSize = c.w.toFixed(3) + 'px ' + c.h.toFixed(3) + 'px';
    uiEl.style.backgroundPosition = (c.g - c.w / 2).toFixed(3) + 'px ' + (c.g - c.h / 2).toFixed(3) + 'px';
    uiEl.classList.toggle('st-preview-rules', previewRules);
    uiEl.textContent = '';
    var state = simRt ? simRt.state() : null;
    var els = state && state.elements.length ? state.elements : (model.elements || []);
    var boxes = state && state.boxes ? state.boxes : {};
    els.forEach(function (e) {
      var box = boxes[e.id] || rt.boxFor(e, model.grid || { cols: 12, rows: 20, gap: 8 });
      var b = node('div', { class: 'st-el' + (selected === e.id ? ' sel' : '') });
      b.style.left = box.left.toFixed(1) + 'px';
      b.style.top = box.top.toFixed(1) + 'px';
      b.style.width = box.width.toFixed(1) + 'px';
      b.style.height = box.height.toFixed(1) + 'px';
      b.classList.toggle('hidden-el', e.visible === false);
      b.appendChild(node('span', { class: 'lbl', text: (e.name || e.id) }));
      var handle = node('div', { class: 'st-handle' });
      b.appendChild(handle);
      // 只有左键选中/拖动控件；右键、中键交给画布做平移（不能在这里 preventDefault）
      b.addEventListener('pointerdown', function (ev) {
        if (ev.button !== 0) return;
        selected = e.id; renderCanvas(); renderProps();
        if (!previewRules) startDrag(ev, e, 'move', b);
      });
      handle.addEventListener('pointerdown', function (ev) {
        if (ev.button !== 0) return;
        ev.stopPropagation(); selected = e.id; renderCanvas(); renderProps();
        if (!previewRules) startDrag(ev, e, 'resize', b);
      });
      uiEl.appendChild(b);
    });
    renderRuleBar();
  }
  function startDrag(ev, e, mode, box) {
    ev.preventDefault();
    var g = gap();
    var cellW = (rt.STAGE_W - g * 2) / cols(), cellH = (rt.STAGE_H - g * 2) / rows();
    drag = { id: e.id, mode: mode, box: box, sx: ev.clientX, sy: ev.clientY,
      col: num(e.col, 0), row: num(e.row, 0), cs: num(e.colSpan, 1), rs: num(e.rowSpan, 1),
      cellW: cellW * zoom, cellH: cellH * zoom };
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
    renderSim();
    renderCanvas();
  }
  function endDrag() {
    if (!drag) return;
    drag.box.classList.remove('snap'); drag = null;
    renderSim(); renderCanvas(); renderProps(); markDirty();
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
  function propColor(label, key, value) {
    var wrap = node('div', { class: 'st-prop' });
    wrap.appendChild(node('label', { text: label }));
    var preset = ['', '#6750a4', '#ff5a1f', '#d0bcff', '#9ee6b0', '#a8c7fa', '#ffb4ab', '#c9a6ff', '#ffd7a8'];
    var row = node('div', { class: 'st-color-row' });
    var inp = node('input', { type: 'color', value: value || '#6750a4' });
    inp.addEventListener('input', function () { updateProp(key, this.value); });
    row.appendChild(inp);
    preset.forEach(function (c) {
      var sw = node('button', { class: 'st-swatch' + (value === c ? ' on' : '') });
      sw.style.background = c || 'transparent';
      if (!c) sw.classList.add('none');
      sw.addEventListener('click', function () { updateProp(key, c); });
      row.appendChild(sw);
    });
    wrap.appendChild(row);
    return wrap;
  }
  function propRange(label, key, value, min, max, step) {
    var wrap = node('div', { class: 'st-prop' });
    var val = num(value, min || 0);
    wrap.appendChild(node('label', { text: label + '：' + val }));
    var inp = node('input', { type: 'range', min: String(min || 0), max: String(max || 100), step: String(step || 1), value: String(val) });
    inp.addEventListener('input', function () {
      updateProp(key, num(this.value, 0));
      var l = wrap.querySelector('label'); if (l) l.textContent = label + '：' + this.value;
    });
    wrap.appendChild(inp);
    return wrap;
  }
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
      varOpts = [{ value: '', label: '—' }];
    }
    var variantBox = propSelect(isEn() ? 'Variant' : '字体变体', 'font.variant', varOpts, String(f.variant || (def ? def.variants[0].id : '')));
    if (!def) variantBox.querySelector('select').disabled = true;
    return [fam, variantBox];
  }
  function propSchemaType(e, pkey) {
    var w = W.get(e.type);
    if (!w || !w.props) return null;
    for (var i = 0; i < w.props.length; i++) if (w.props[i].key === pkey) return w.props[i];
    return null;
  }
  function updateProp(key, raw) {
    var e = find(selected); if (!e) return;
    var v = NUM_KEYS[key] ? num(raw, 0) : raw;
    if (key === 'visible' || key === 'avoid') v = !!raw;
    if (key.indexOf('font.') === 0) {
      e.font = e.font || {};
      e.font[key.slice(5)] = v;
      if (key === 'font.family') {
        var d = F ? F.family(v) : null;
        e.font.variant = d && d.variants.length ? d.variants[0].id : '';
        e.font.weight = ''; e.font.style = '';
      }
      if (key === 'font.variant') { e.font.weight = ''; e.font.style = ''; }
    }
    else if (key.indexOf('props.') === 0) {
      e.props = e.props || {};
      var pk = key.slice(6);
      var schema = propSchemaType(e, pk);
      // 按 schema 声明类型做归一化：bool → boolean，number/range → number
      if (schema && schema.type === 'bool') v = !!raw;
      else if (schema && (schema.type === 'number' || schema.type === 'range')) v = num(raw, 0);
      e.props[pk] = v;
    }
    else e[key] = v;
    clampAll(); renderSim(); renderCanvas(); renderProps(); markDirty();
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

    box.appendChild(node('div', { class: 'muted', text: '参数（' + (w ? w.name : e.type) + '）' }));
    (w && w.props || []).forEach(function (p) {
      var val = (e.props || {})[p.key];
      if (val === undefined) val = p.default;
      if (p.type === 'bool') box.appendChild(propBool(p.label, 'props.' + p.key, val));
      else if (p.type === 'multiline') box.appendChild(propInput(p.label, 'props.' + p.key, val || '', 'textarea'));
      else if (p.type === 'number') box.appendChild(propInput(p.label, 'props.' + p.key, val == null ? '' : val, 'number'));
      else if (p.type === 'select') {
        var opts = (p.options || []).map(function (o) { return { value: o.v, label: o.l }; });
        box.appendChild(propSelect(p.label, 'props.' + p.key, opts, val));
      }
      else if (p.type === 'color') box.appendChild(propColor(p.label, 'props.' + p.key, val));
      else if (p.type === 'range') box.appendChild(propRange(p.label, 'props.' + p.key, val, p.min, p.max, p.step));
      else box.appendChild(propInput(p.label, 'props.' + p.key, val || '', 'text'));
    });

    box.appendChild(propBool('参与反射避让', 'avoid', !!e.avoid));
    box.appendChild(propInput('避让强度', 'props.strength', (e.props && e.props.strength) || 1, 'number'));

    var del = node('button', { class: 'btn tiny danger', text: '删除控件' });
    del.addEventListener('click', function () {
      model.elements = (model.elements || []).filter(function (x) { return x.id !== e.id; });
      selected = null; render(); markDirty();
    });
    box.appendChild(node('div', { class: 'st-actions' }, [del]));
  }
  function render() {
    $('stCols').value = cols(); $('stRows').value = rows();
    $('stRules').value = JSON.stringify(model.rules || [], null, 2);
    renderSim(); renderCanvas(); renderProps(); renderRuleBar();
  }

  function open(layout, cb) {
    if (!root) build();
    var m = clone(layout && layout.json ? layout.json : rt.defaults());
    tabs = [];
    addTab({ name: (layout && layout.name) || '未命名 Layout', fileName: null, model: m });
    onSave = cb || null;
    $('stGuideText').textContent = isEn() ? GUIDE_EN : GUIDE_ZH;
    root.classList.add('on'); openFlag = true;
    renderTabs(); render();
    // 等布局完成后再 fit + 居中（st-center 的 flex 尺寸此时才可用）
    requestAnimationFrame(function () { fitStage(); });
  }
  function close() {
    if (!openFlag) return;
    root.classList.remove('on'); openFlag = false; onSave = null;
    if (rt && rt.reapply) rt.reapply();
  }

  window.CastboardStudio = {
    open: open, close: close, isOpen: function () { return openFlag; },
    render: function () { if (root) render(); },
    publish: function () { publishCurrent(true); }
  };
})();
