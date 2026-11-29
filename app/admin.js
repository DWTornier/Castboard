/* ============================================================
   Castboard · 单客户端管理面板（Material You）
   同一份 app 跑在镜子 / 手机 / 电脑上；控制端只是角色。
   C 键或右下角 CB 唤出。设备管理里可选任意设备全屏展示 Dashboard。
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.CastboardConfig;
  var store = window.CastboardStore;
  var disc = window.CastboardDiscovery;
  var runtime = window.CastboardLayoutRuntime;
  var editor = window.CastboardLayoutEditor;
  var fullscreen = window.CastboardFullscreen;
  var TS = window.TornierService || { uid: 'v-local' };
  var $ = function (id) { return document.getElementById(id); };
  var lastSync = { offline: true, since: 0 };
  var editing = null, open = false;

  function h(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k === 'value') n.value = attrs[k];
      else if (k === 'onclick') n.addEventListener('click', attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) {
      if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }
  function short(u) { return String(u || '').slice(0, 20); }
  function fmtTs(ts) {
    if (!ts) return '—';
    var d = new Date(Number(ts) * 1000);
    return isNaN(d.getTime()) ? '—' : d.toLocaleTimeString('zh-CN', { hour12: false });
  }
  function online(d) {
    return (Date.now() / 1000 - (Number(d.ts) || 0)) <= (CFG.get('controllerTtlMs') / 1000);
  }
  function layoutName(id) {
    var l = store.get().layouts[id];
    return l && !l.deleted ? l.name : '(已删除)';
  }
  function isTyping(n) {
    return n && (/^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName) || n.isContentEditable);
  }

  function build() {
    var p = document.createElement('div');
    p.id = 'cbPanel';
    p.innerHTML = `
      <header>
        <div class="cb-title">CASTBOARD <span>LAN · CONTROL / SYNC</span></div>
        <button id="cbClose" title="关闭">×</button>
      </header>
      <div class="cb-body">
        <section>
          <h3>连接 <span id="cbStatus" class="cb-tag off">—</span></h3>
          <div id="cbEndpointInfo" class="cb-muted"></div>
          <label>节点地址 <input id="cbNodeHost" placeholder="127.0.0.1"></label>
          <label>节点端口 <input id="cbNodePort" type="number" min="1" max="65535"></label>
          <label>组键（同一个家的设备必须一致） <input id="cbGroup" placeholder="home:default"></label>
          <label>设备名 <input id="cbName" placeholder="留空自动命名"></label>
          <label>角色
            <select id="cbRole">
              <option value="both">both · 可控制也可显示</option>
              <option value="controller">controller · 只做控制端</option>
              <option value="display">display · 只做显示端</option>
            </select>
          </label>
          <label>额外可直连地址（跨网段，每行一个）
            <textarea id="cbEndpoints" rows="2" placeholder="http://192.168.2.20:8787"></textarea>
          </label>
          <button id="cbSave" class="cb-btn primary">保存并重新同步</button>
        </section>

        <section>
          <h3>局域网 Castboards <span id="cbPeerCount" class="cb-tag">0</span></h3>
          <div id="cbPeers"></div>
          <div class="cb-actions">
            <input id="cbPeerUrl" placeholder="http://192.168.2.20:8787" style="flex:1;min-width:150px">
            <button id="cbPeerAdd" class="cb-btn tiny">添加设备</button>
          </div>
          <div class="cb-muted">同子网自动发现；跨 WiFi 手动加一台后，节点会互传整张网。</div>
        </section>

        <section>
          <h3>控制端 <button id="cbFind" class="cb-btn tiny ghost">重新发现</button></h3>
          <div id="cbCtrl"></div>
        </section>

        <section>
          <h3>我的设备 <span id="cbDeviceCount" class="cb-muted"></span></h3>
          <div id="cbDevices"></div>
        </section>

        <section>
          <h3>传感器状态 <span id="cbSensorState" class="cb-muted"></span></h3>
          <div id="cbSensors"></div>
          <div class="cb-actions">
            <button id="cbSensorAway" class="cb-btn tiny">模拟：人离开</button>
            <button id="cbSensorHome" class="cb-btn tiny">模拟：人来了</button>
          </div>
          <div class="cb-muted">真实使用时由外部传感器/网关发布 sensor.set 事件，规则引擎自动重排。</div>
        </section>

        <section>
          <h3>Layout <button id="cbNew" class="cb-btn tiny ghost">新建</button></h3>
          <div id="cbLayouts"></div>
          <div id="cbEditor" class="cb-editor" hidden>
            <div class="cb-row"><b>编辑 Layout</b><button id="cbEdClose" class="cb-btn tiny ghost">收起</button></div>
            <div class="cb-muted">ID: <span id="cbEdId"></span></div>
            <label>名称 <input id="cbEdName"></label>
            <label>内容 (JSON，高级) <textarea id="cbEdJson" rows="6" spellcheck="false"></textarea></label>
            <div class="cb-actions">
              <button id="cbEdGrid" class="cb-btn tiny primary">打开网格编辑器</button>
              <button id="cbEdSave" class="cb-btn tiny">保存并同步</button>
              <button id="cbEdDelete" class="cb-btn tiny danger">删除</button>
            </div>
            <div id="cbEdErr" class="cb-err"></div>
          </div>
        </section>

        <footer>
          <button id="cbHello" class="cb-btn tiny ghost">发布本机</button>
          <button id="cbPull" class="cb-btn tiny ghost">立即拉取</button>
          <button id="cbFsExit" class="cb-btn tiny ghost">退出全屏</button>
          <button id="cbReset" class="cb-btn tiny danger">清空本地状态</button>
          <div class="cb-muted">本机节点：node castboard-node.mjs · ESC 退出全屏 · C 开关面板</div>
        </footer>
      </div>`;
    document.body.appendChild(p);

    var t = document.createElement('button');
    t.id = 'cbToggle';
    t.textContent = 'CB';
    t.title = 'Castboard 控制面板 (C)';
    document.body.appendChild(t);
    return p;
  }
  var panel = build();

  function setOpen(on) {
    open = on;
    panel.classList.toggle('on', open);
    if (open) render();
  }
  function toggle() { setOpen(!open); }

  /* ---------- 渲染 ---------- */
  function renderStatus() {
    var s = $('cbStatus');
    var peers = disc.peers().length;
    s.textContent = (lastSync.offline ? '节点未连接' : '已同步') + ' · since ' + lastSync.since +
      ' · 待发 ' + store.pending() + ' · peers ' + peers;
    s.className = 'cb-tag ' + (lastSync.offline ? 'off' : 'on');
    $('cbEndpointInfo').textContent = '事件端点：' + CFG.get('endpoint') + ' ｜ 本机节点：' + CFG.nodeBase();
  }
  function renderCtrl() {
    var c = disc.current();
    var box = $('cbCtrl');
    box.textContent = '';
    if (!c.uid) {
      box.appendChild(h('div', { class: 'cb-muted', text: '未发现有效控制端（同组 · 非本机 · 5 分钟内有心跳）' }));
      return;
    }
    box.appendChild(h('div', { class: 'cb-row' }, [
      h('b', { text: c.device.name || c.uid }),
      h('span', { class: 'cb-tag ' + (c.mode === 'lan' ? 'on' : ''), text: c.mode === 'lan' ? 'LAN 直连' : '事件流' })
    ]));
    box.appendChild(h('div', { class: 'cb-muted', text: short(c.uid) + (c.endpoint ? ' · ' + c.endpoint : '') +
      ' · 候选 ' + c.candidates + ' · peers ' + c.peers }));
  }
  function renderPeers() {
    var box = $('cbPeers');
    box.textContent = '';
    var ps = disc.peers();
    $('cbPeerCount').textContent = ps.length + ' 台';
    if (disc.nodeOffline()) {
      box.appendChild(h('div', { class: 'cb-muted', text: '本机节点未启动：请在 Castboard 目录运行 node castboard-node.mjs' }));
    }
    if (!ps.length) {
      box.appendChild(h('div', { class: 'cb-muted', text: '暂未发现其他 Castboard（同子网会自动出现）' }));
      return;
    }
    ps.forEach(function (p) {
      var row = h('div', { class: 'cb-item cb-peer' }, [
        h('div', { class: 'cb-row' }, [
          h('b', { text: (p.name || p.nodeId || p.url) }),
          h('span', { class: 'cb-tag ' + (p.online === false ? 'off' : 'on'), text: p.online === false ? '离线' : '在线' })
        ]),
        h('div', { class: 'cb-muted url', text: p.url + (p.uid ? ' · uid ' + short(p.uid) : ' · 未上报 uid') })
      ]);
      var fs = h('button', { class: 'cb-btn tiny', text: '全屏展示' });
      fs.disabled = !p.uid;
      fs.addEventListener('click', function () { fullscreen.request(p.uid, false); });
      var rm = h('button', { class: 'cb-btn tiny ghost', text: '移除' });
      rm.addEventListener('click', function () { disc.removePeer(p.url).then(renderPeers); });
      row.appendChild(h('div', { class: 'cb-actions' }, [fs, rm]));
      box.appendChild(row);
    });
  }
  function renderDevices() {
    var box = $('cbDevices');
    box.textContent = '';
    var ds = store.devices().sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    $('cbDeviceCount').textContent = ds.length + ' 台';
    if (!ds.length) { box.appendChild(h('div', { class: 'cb-muted', text: '暂无设备' })); return; }
    ds.forEach(function (d) {
      var bound = store.bindingFor(d.uid);
      var row = h('div', { class: 'cb-item' }, [
        h('div', { class: 'cb-row' }, [
          h('b', { text: (d.name || d.uid) + (d.uid === TS.uid ? ' (本机)' : '') }),
          h('span', { class: 'cb-tag ' + (online(d) ? 'on' : 'off'), text: online(d) ? '在线' : '离线' })
        ]),
        h('div', { class: 'cb-muted', text: short(d.uid) + ' · ' + (d.role || 'both') + ' · ' + fmtTs(d.ts) }),
        h('div', { class: 'cb-muted', text: '绑定：' + (bound ? layoutName(bound.layoutId) : '无') })
      ]);
      var sel = h('select', { class: 'cb-sel' });
      sel.appendChild(h('option', { value: '', text: '— 不绑定 —' }));
      store.layouts().forEach(function (l) { sel.appendChild(h('option', { value: l.id, text: l.name })); });
      if (bound) sel.value = bound.layoutId;
      var bindBtn = h('button', { class: 'cb-btn tiny', text: '绑定' });
      bindBtn.addEventListener('click', function () {
        if (sel.value) store.publish('layout.bind', { layoutId: sel.value, deviceUid: d.uid });
        else store.publish('layout.unbind', { deviceUid: d.uid });
      });
      var prefBtn = h('button', { class: 'cb-btn tiny ghost', text: '设为控制端' });
      prefBtn.addEventListener('click', function () { CFG.set('preferredController', d.uid); disc.refresh(); });
      var fsBtn = h('button', { class: 'cb-btn tiny', text: '全屏 Dashboard' });
      fsBtn.addEventListener('click', function () { fullscreen.request(d.uid, d.uid === TS.uid); });
      row.appendChild(h('div', { class: 'cb-actions' }, [sel, bindBtn, prefBtn, fsBtn]));
      box.appendChild(row);
    });
  }
  function renderSensors() {
    var box = $('cbSensors');
    box.textContent = '';
    var ss = store.sensors(), keys = Object.keys(ss);
    $('cbSensorState').textContent = keys.length + ' 项';
    if (!keys.length) { box.appendChild(h('div', { class: 'cb-muted', text: '暂无传感器状态' })); return; }
    keys.forEach(function (k) {
      box.appendChild(h('div', { class: 'cb-row' }, [
        h('b', { text: k }),
        h('span', { class: 'cb-tag', text: String(ss[k].value) })
      ]));
      box.appendChild(h('div', { class: 'cb-muted', text: fmtTs(ss[k].ts) }));
    });
  }
  function renderLayouts() {
    var box = $('cbLayouts');
    box.textContent = '';
    var ls = store.layouts().sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    if (!ls.length) box.appendChild(h('div', { class: 'cb-muted', text: '还没有 Layout' }));
    ls.forEach(function (l) {
      var b = h('button', { class: 'cb-item cb-layout', text: l.name });
      b.addEventListener('click', function () { openEditor(l.id); });
      box.appendChild(b);
    });
  }
  function render() {
    renderStatus(); renderCtrl(); renderPeers(); renderDevices(); renderSensors(); renderLayouts();
  }

  /* ---------- 配置 ---------- */
  function fillConfig() {
    var c = CFG.get();
    $('cbNodeHost').value = c.nodeHost || '';
    $('cbNodePort').value = c.nodePort || 8787;
    $('cbGroup').value = c.group || '';
    $('cbName').value = c.deviceName || '';
    $('cbRole').value = c.role || 'both';
    $('cbEndpoints').value = (c.endpoints || []).join('\n');
  }

  /* ---------- Layout 编辑 ---------- */
  function currentJson() {
    try {
      var j = JSON.parse($('cbEdJson').value || '{}');
      if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('必须是对象');
      $('cbEdErr').textContent = '';
      return j;
    } catch (e) { $('cbEdErr').textContent = 'JSON 解析失败：' + e.message; return null; }
  }
  function openEditor(id) {
    editing = id;
    $('cbEditor').hidden = false;
    var l = id === '__new__' ? null : store.get().layouts[id];
    $('cbEdId').textContent = l ? l.id : '(保存时生成)';
    $('cbEdName').value = l ? l.name : '';
    $('cbEdJson').value = JSON.stringify(l ? (l.json || {}) : runtime.defaults(), null, 2);
    $('cbEdErr').textContent = '';
  }
  function closeEditor() { $('cbEditor').hidden = true; editing = null; }
  function saveLayout(name, json) {
    var id = (editing && editing !== '__new__') ? editing
      : 'L-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    $('cbEdName').value = name;
    $('cbEdJson').value = JSON.stringify(json, null, 2);
    store.publish('layout.set', { id: id, name: name, json: json });
    $('cbEdErr').textContent = '';
  }

  /* ---------- 事件 ---------- */
  $('cbToggle').addEventListener('click', toggle);
  $('cbClose').addEventListener('click', function () { setOpen(false); });
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'c' || e.key === 'C') && !isTyping(e.target) && !editor.isOpen()) toggle();
  });

  $('cbSave').addEventListener('click', function () {
    CFG.set('nodeHost', $('cbNodeHost').value.trim() || '127.0.0.1');
    CFG.set('nodePort', parseInt($('cbNodePort').value, 10) || 8787);
    CFG.set('deviceName', $('cbName').value.trim());
    CFG.set('role', $('cbRole').value);
    CFG.set('endpoints', $('cbEndpoints').value.split(/\r?\n/)
      .map(function (s) { return s.trim(); }).filter(Boolean));
    var grp = $('cbGroup').value.trim() || 'home:default';
    if (grp !== CFG.get('group')) store.resync(grp);
    else { store.hello(); store.pull(); }
    disc.refresh();
    renderStatus();
  });
  $('cbPeerAdd').addEventListener('click', function () {
    var u = $('cbPeerUrl').value.trim();
    if (!u) return;
    disc.addPeer(u).then(function () { $('cbPeerUrl').value = ''; renderPeers(); });
  });
  $('cbSensorAway').addEventListener('click', function () {
    store.publish('sensor.set', { key: 'presence', value: 'away' });
  });
  $('cbSensorHome').addEventListener('click', function () {
    store.publish('sensor.set', { key: 'presence', value: 'home' });
  });
  $('cbNew').addEventListener('click', function () { openEditor('__new__'); });
  $('cbEdClose').addEventListener('click', closeEditor);
  $('cbEdGrid').addEventListener('click', function () {
    var json = currentJson();
    if (!json) return;
    editor.open({ id: editing, name: $('cbEdName').value, json: json }, function (name, j) {
      saveLayout(name, j);
    });
  });
  $('cbEdSave').addEventListener('click', function () {
    var json = currentJson();
    if (!json) return;
    if (JSON.stringify(json).length > 60000) { $('cbEdErr').textContent = 'JSON 超过 60KB，请精简'; return; }
    saveLayout($('cbEdName').value.trim() || '未命名 Layout', json);
  });
  $('cbEdDelete').addEventListener('click', function () {
    if (!editing || editing === '__new__') return;
    if (!confirm('删除这个 Layout？相关绑定也会解除。')) return;
    store.publish('layout.delete', { id: editing });
    closeEditor();
  });
  $('cbFind').addEventListener('click', function () {
    store.pull().then(function () { return disc.refresh(); });
  });
  $('cbHello').addEventListener('click', function () { store.hello(); });
  $('cbPull').addEventListener('click', function () { store.pull(); });
  $('cbFsExit').addEventListener('click', function () { fullscreen.exit(); });
  $('cbReset').addEventListener('click', function () {
    if (!confirm('清空本地状态并重新拉取？')) return;
    store.reset(); store.hello(); store.pull();
  });

  store.on('change', render);
  store.on('sync', function (e) { lastSync = e.detail || lastSync; renderStatus(); });
  window.addEventListener('castboard:controller', renderCtrl);
  window.addEventListener('castboard:peers', renderPeers);

  fillConfig();
  render();
})();
