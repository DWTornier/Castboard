/* ============================================================
   Castboard · 地图服务商配置

   - 图标网格由 /api/map/providers 提供；用旧 node 后端时回退到内置定义
   - Key 只存本机（/api/map/config 或 localStorage），绝不进事件流
   - 顺序 / 启用开关经 map.providers.set 同步给同组其它设备
   - 列表可拖动：第 1 个主用，其后按列表顺序自动降级备选
   - 测试路线会打 /api/route，返回实际命中服务商与尝试顺序
   ============================================================ */
(function () {
  'use strict';

  var store = window.CastboardStore;
  var CFG = window.CastboardConfig;
  var $ = function (id) { return document.getElementById(id); };
  var LS = 'castboard.map.v1';

  var FALLBACK = [
    { id: 'amap', name: '高德地图', color: '#00A6E9', crs: 'GCJ-02', needKey: true, keyHint: '高德开放平台 Web 服务 Key', note: '国内覆盖好，坐标系 GCJ-02' },
    { id: 'baidu', name: '百度地图', color: '#3B4FE0', crs: 'BD-09', needKey: true, keyHint: '百度地图开放平台 AK', note: 'BD-09 坐标需转换' },
    { id: 'tencent', name: '腾讯位置服务', color: '#07C160', crs: 'GCJ-02', needKey: true, keyHint: '腾讯位置服务 Key', note: '微信生态友好' },
    { id: 'osrm', name: 'OSM / OSRM', color: '#7EB43B', crs: 'WGS-84', needKey: false, keyHint: '可留空；此处可填自定义 OSRM 服务地址', note: '无需 Key，境外数据更全' }
  ];

  var ICONS = {
    amap: 'M12 2 3 7v10l9 5 9-5V7z M12 6.5 7.5 9v6L12 17.5l4.5-2.5V9z',
    baidu: 'M6 4a3 3 0 0 1 3 3v1h6V7a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0v-1H9v1a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3z M9 9v6 M15 9v6',
    tencent: 'M12 3c5 0 9 3.6 9 8.2 0 3-1.8 5.5-4.5 7L12 21l-4.5-2.8C4.8 16.7 3 14.2 3 11.2 3 6.6 7 3 12 3z M8.5 11.5h7 M12 8v7',
    osrm: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M4 12h16 M12 4c2.5 2.4 4 5 4 8s-1.5 5.6-4 8 M12 4c-2.5 2.4-4 5-4 8s1.5 5.6 4 8'
  };

  var providers = FALLBACK.slice();
  var cfg = { order: ['amap', 'baidu', 'tencent', 'osrm'],
              enabled: { amap: true, baidu: false, tencent: false, osrm: true },
              keys: {}, hosts: {} };
  var apiAvailable = false, section = null, dragId = null, lastMetaSig = '', applying = false;

  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }
  function h(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k === 'value') n.value = attrs[k];
      else if (k === 'onclick') n.addEventListener('click', attrs[k]);
      else if (k === 'checked') n.checked = !!attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function find(id) {
    return providers.filter(function (p) { return p.id === id; })[0] || null;
  }
  function loadLocal() {
    try {
      var raw = localStorage.getItem(LS);
      if (!raw) return;
      var o = JSON.parse(raw);
      if (o && Array.isArray(o.order)) cfg.order = o.order;
      if (o && o.enabled) cfg.enabled = o.enabled;
      if (o && o.keys) cfg.keys = o.keys;
      if (o && o.hosts) cfg.hosts = o.hosts;
    } catch (e) { }
  }
  function saveLocal() {
    try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch (e) { }
  }
  function normalizeOrder() {
    var valid = {};
    providers.forEach(function (p) { valid[p.id] = true; });
    var order = cfg.order.filter(function (id) { return valid[id]; });
    providers.forEach(function (p) { if (order.indexOf(p.id) < 0) order.push(p.id); });
    cfg.order = order;
  }
  function metaSig() { return JSON.stringify([cfg.order, cfg.enabled]); }

  async function load() {
    loadLocal();
    try {
      var pr = await fetch(CFG.nodeBase() + '/api/map/providers');
      if (!pr.ok) throw new Error('no providers api');
      var pj = await pr.json();
      if (pj && Array.isArray(pj.providers) && pj.providers.length) providers = pj.providers;
      var cr = await fetch(CFG.nodeBase() + '/api/map/config');
      if (!cr.ok) throw new Error('no config api');
      var cj = await cr.json();
      apiAvailable = true;
      if (Array.isArray(cj.order)) cfg.order = cj.order;
      if (cj.enabled) cfg.enabled = cj.enabled;
      if (cj.keys) cfg.keys = cj.keys;
      if (cj.hosts) cfg.hosts = cj.hosts;
    } catch (e) {
      apiAvailable = false;   // 旧 node 后端 / 纯静态预览：只用本地配置
    }
    normalizeOrder();
    saveLocal();
    mergeFromStore();
    render();
  }

  function mergeFromStore() {
    var m = store.mapProviders();
    if (m && Array.isArray(m.order) && m.order.length) {
      cfg.order = m.order.slice();
      if (m.enabled) cfg.enabled = clone(m.enabled);
      normalizeOrder();
    }
  }

  async function save() {
    saveLocal();
    if (apiAvailable) {
      try {
        await fetch(CFG.nodeBase() + '/api/map/config', {
          method: 'POST', mode: 'cors',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cfg)
        });
      } catch (e) { }
    }
    applying = true;
    store.publish('map.providers.set', {
      order: cfg.order.slice(), enabled: clone(cfg.enabled)
    });
    applying = false;
    lastMetaSig = metaSig();
    render();
  }

  function iconNode(p) {
    var box = h('span', { class: 'cb-map-icon' });
    box.style.setProperty('--p-color', p.color || '#888');
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'cb-map-svg');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[p.id] || ICONS.osrm);
    svg.appendChild(path);
    box.appendChild(svg);
    return box;
  }

  function rankLabel(id, active) {
    var i = active.indexOf(id);
    if (i < 0) return { text: '未参与', cls: 'off' };
    if (i === 0) return { text: '主用', cls: 'on' };
    return { text: '备选 ' + i, cls: '' };
  }

  function render() {
    if (!section) build();
    var list = $('cbMapList');
    if (!list) return;
    list.textContent = '';
    var active = cfg.order.filter(function (id) {
      var p = find(id);
      return cfg.enabled[id] && p && (!p.needKey || String(cfg.keys[id] || '').trim() !== '');
    });

    cfg.order.forEach(function (id) {
      var p = find(id);
      if (!p) return;
      var rank = rankLabel(id, active);
      var noKey = p.needKey && !String(cfg.keys[id] || '').trim();

      var keyInput = h('input', {
        class: 'cb-map-key', type: 'password',
        placeholder: p.keyHint || 'Key', value: cfg.keys[id] || ''
      });
      keyInput.addEventListener('input', function () {
        cfg.keys[id] = this.value;
        saveLocal();
        if (id === 'osrm') cfg.hosts.osrm = this.value;
      });
      keyInput.addEventListener('change', function () { render(); });

      var toggle = h('input', { type: 'checkbox', checked: !!cfg.enabled[id] });
      toggle.addEventListener('change', function () {
        cfg.enabled[id] = this.checked;
        save();
      });
      var sw = h('label', { class: 'cb-switch' }, [toggle, h('span', { class: 'cb-switch-track' })]);

      var showBtn = h('button', { class: 'cb-btn tiny ghost', text: '显示' });
      showBtn.addEventListener('click', function () {
        var isPass = keyInput.type === 'password';
        keyInput.type = isPass ? 'text' : 'password';
        showBtn.textContent = isPass ? '隐藏' : '显示';
      });

      var row = h('div', {
        class: 'cb-map-row' + (cfg.enabled[id] ? '' : ' disabled'),
        draggable: 'true', 'data-id': id
      }, [
        h('span', { class: 'cb-map-grip', text: '⋮⋮', title: '拖动调整备选顺序' }),
        iconNode(p),
        h('div', { class: 'cb-map-main' }, [
          h('div', { class: 'cb-row' }, [
            h('b', { text: p.name }),
            h('span', { class: 'cb-tag ' + (noKey ? 'off' : rank.cls), text: noKey ? '缺 Key' : rank.text })
          ]),
          h('div', { class: 'cb-muted', text: (p.crs || '') + ' · ' + (p.note || p.keyHint || '') }),
          h('div', { class: 'cb-map-keyrow' }, [keyInput, showBtn])
        ]),
        sw
      ]);

      row.addEventListener('dragstart', function (e) {
        dragId = id;
        row.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          try { e.dataTransfer.setData('text/plain', id); } catch (err) { }
        }
      });
      row.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        row.classList.add('dragover');
      });
      row.addEventListener('dragleave', function () { row.classList.remove('dragover'); });
      row.addEventListener('drop', function (e) {
        e.preventDefault();
        row.classList.remove('dragover');
        var src = dragId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
        if (!src || src === id) return;
        var from = cfg.order.indexOf(src), to = cfg.order.indexOf(id);
        if (from < 0 || to < 0) return;
        cfg.order.splice(from, 1);
        cfg.order.splice(to, 0, src);
        save();
      });
      row.addEventListener('dragend', function () {
        dragId = null;
        Array.prototype.forEach.call(document.querySelectorAll('.cb-map-row'), function (n) {
          n.classList.remove('dragging', 'dragover');
        });
      });

      list.appendChild(row);
    });

    var state = $('cbMapState');
    if (state) {
      state.textContent = active.length + ' 家可用' + (apiAvailable ? ' · 本机代理' : ' · 仅本地配置');
      state.className = 'cb-tag ' + (active.length ? 'on' : 'off');
    }
  }

  function build() {
    var body = document.querySelector('#cbPanel .cb-body');
    if (!body) return;
    section = document.createElement('section');
    section.id = 'cbMapSection';
    section.innerHTML = `
      <h3>地图服务 <span id="cbMapState" class="cb-tag">—</span></h3>
      <div class="cb-muted">拖动每行左侧手柄调整顺序：第 1 个为主用，其后按列表顺序自动降级备选。Key 只保存在本机，不参与同步。</div>
      <div id="cbMapList"></div>
      <div class="cb-actions">
        <input id="cbMapFrom" placeholder="起点 经度,纬度" value="121.4737,31.2304">
        <input id="cbMapTo" placeholder="终点 经度,纬度" value="121.5000,31.2800">
      </div>
      <div class="cb-actions">
        <button id="cbMapTest" class="cb-btn tiny">测试路线</button>
        <button id="cbMapSave" class="cb-btn tiny primary">保存并同步顺序</button>
      </div>
      <div id="cbMapResult" class="cb-muted"></div>`;
    body.appendChild(section);

    $('cbMapSave').addEventListener('click', save);
    $('cbMapTest').addEventListener('click', testRoute);
  }

  async function testRoute() {
    var out = $('cbMapResult');
    if (!out) return;
    if (!apiAvailable) {
      out.textContent = '当前未由 castboard.exe 托管，/api/route 不可用；用 exe 启动后可测试备选顺序。';
      return;
    }
    var from = ($('cbMapFrom').value || '').trim(), to = ($('cbMapTo').value || '').trim();
    out.textContent = '正在按备选顺序请求…';
    try {
      var r = await fetch(CFG.nodeBase() + '/api/route?from=' + encodeURIComponent(from) +
        '&to=' + encodeURIComponent(to) + '&noCache=1');
      var j = await r.json();
      if (!r.ok) {
        var tries = (j.attempts || []).map(function (a) {
          return a.provider + (a.ok ? ' ✓' : ' ✗ ' + (a.error || ''));
        }).join(' → ');
        out.textContent = '全部失败：' + (j.error || '') + (tries ? ' ｜ ' + tries : '');
        return;
      }
      var tries2 = (j.attempts || []).map(function (a) {
        return a.provider + (a.ok ? ' ✓' : ' ✗');
      }).join(' → ');
      out.textContent = '命中 ' + j.provider + ' · ' + (j.pointsWgs84 || []).length +
        ' 个点 · ' + (j.cached ? '缓存' : '实时') + ' ｜ ' + tries2;
      try {
        window.dispatchEvent(new CustomEvent('castboard:route', { detail: j }));
      } catch (e) { }
    } catch (e) {
      out.textContent = '请求失败：' + e.message;
    }
  }

  window.CastboardMapConfig = {
    config: function () { return clone(cfg); },
    render: render,
    save: save,
    testRoute: testRoute,
    route: function (from, to, mode) {
      return fetch(CFG.nodeBase() + '/api/route?from=' + encodeURIComponent(from) +
        '&to=' + encodeURIComponent(to) + '&mode=' + encodeURIComponent(mode || 'driving'))
        .then(function (r) { return r.json(); });
    }
  };

  // 同组其它设备改了顺序/开关时跟着变，但不因为自己的 publish 反复重绘
  store.on('change', function () {
    if (applying) return;
    var before = metaSig();
    mergeFromStore();
    if (metaSig() !== before || before !== lastMetaSig) {
      lastMetaSig = metaSig();
      saveLocal();
      render();
    }
  });

  load();
})();
