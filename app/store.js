/* ============================================================
   Castboard · 事件流状态机（LAN / 云通用）

   状态不是「某台设备拥有」，而是同一个 group 的事件流回放出来的：
     layout.set / delete / bind / unbind   布局与绑定
     device.hello / heartbeat / fullscreen / fullscreen.exit  设备与全屏指令
     sensor.set                           外部传感器状态（规则引擎输入）
     map.providers.set                    地图服务商顺序/开关（不含 Key）
   冲突 LWW（ts 大者胜，ts 相同比 uid），_op 幂等去重；
   离线先本地乐观 apply，再进 outbox，恢复后重发。
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.CastboardConfig;
  var TS = window.TornierService || {
    uid: 'v-local',
    send: function () { return Promise.resolve(false); },
    state: function () { return Promise.resolve({ events: [], next: 0, hasMore: false, offline: true }); },
    setGroup: function () { },
    setEndpoint: function () { }
  };
  var SERVICE = CFG.get('service');
  var GROUP = CFG.get('group');
  var STATE_KEY, OUTBOX_KEY;

  function setKeys() {
    STATE_KEY = 'castboard.state.v1.' + SERVICE + '.' + GROUP;
    OUTBOX_KEY = 'castboard.outbox.v1.' + SERVICE + '.' + GROUP;
  }
  function empty() {
    return {
      layouts: {}, devices: {}, bindings: {}, sensors: {}, hardware: {},
      fullscreen: {}, mapProviders: {}, fonts: null,
      meta: { since: 0, applied: {} }
    };
  }
  var state = empty(), queue = [];
  setKeys();

  function emit(name, detail) {
    try { window.dispatchEvent(new CustomEvent('castboard:' + name, { detail: detail || {} })); }
    catch (e) { }
  }

  function load() {
    state = empty();
    queue = [];
    try {
      var raw = localStorage.getItem(STATE_KEY);
      if (raw) {
        var o = JSON.parse(raw);
        if (o && o.layouts && o.devices && o.bindings && o.meta) state = o;
        if (!state.meta.applied) state.meta.applied = {};
        if (!state.sensors) state.sensors = {};
        if (!state.hardware) state.hardware = {};
        if (!state.fullscreen) state.fullscreen = {};
        if (!state.mapProviders) state.mapProviders = {};
        if (!state.fonts) state.fonts = null;
      }
      var q = localStorage.getItem(OUTBOX_KEY);
      if (q) { var arr = JSON.parse(q); if (Array.isArray(arr)) queue = arr; }
    } catch (e) { /* 本地状态损坏时重建 */ }
  }

  function persist() {
    try {
      var keys = Object.keys(state.meta.applied || {});
      if (keys.length > 800) keys.slice(0, 400).forEach(function (k) { delete state.meta.applied[k]; });
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(queue));
    } catch (e) { }
  }

  /* ---------- 事件回放 ---------- */
  function applyEvent(e, force) {
    if (!e || !e.kind) return;
    var p = e.payload || {};
    if (p._op) {
      if (state.meta.applied[p._op]) return;   // 本地乐观写入 + 回显，幂等
      state.meta.applied[p._op] = 1;
    }
    var ts = Number(e.ts || 0) || 0;
    var uid = String(e.uid || '');
    function newer(prev) {
      if (force) return true;   // 本机用户刚做的操作，必须覆盖同秒内的上一条本地写入
      if (!prev) return true;
      if (ts !== (prev.ts || 0)) return ts > (prev.ts || 0);
      return uid > (prev.uid || '');
    }
    var id, du, lid, key, d, prev;
    switch (e.kind) {
      case 'layout.set':
        id = String(p.id || '').slice(0, 64);
        if (!id) return;
        d = { id: id, name: String(p.name || id).slice(0, 80), json: p.json || {},
              ts: ts, uid: uid, opId: p._op || '' };
        if (newer(state.layouts[id])) state.layouts[id] = d;
        break;

      case 'layout.delete':
        id = String(p.id || '').slice(0, 64);
        if (!id) return;
        if (newer(state.layouts[id])) {
          state.layouts[id] = { id: id, deleted: true, ts: ts, uid: uid, opId: p._op || '' };
          Object.keys(state.bindings).forEach(function (k) {
            if (state.bindings[k].layoutId === id) delete state.bindings[k];
          });
        }
        break;

      case 'layout.bind':
        du = String(p.deviceUid || '').slice(0, 64);
        lid = String(p.layoutId || '').slice(0, 64);
        if (!du || !lid) return;
        d = { layoutId: lid, deviceUid: du, by: uid, ts: ts, uid: uid, opId: p._op || '' };
        if (newer(state.bindings[du])) state.bindings[du] = d;
        break;

      case 'layout.unbind':
        du = String(p.deviceUid || '').slice(0, 64);
        if (!du) return;
        if (newer(state.bindings[du])) delete state.bindings[du];
        break;

      case 'device.hello':
      case 'device.heartbeat':
        du = String(p.uid || uid).slice(0, 64);
        if (!du) return;
        prev = state.devices[du];
        d = {
          uid: du,
          name: p.name || (prev && prev.name) || du,
          role: p.role || (prev && prev.role) || 'both',
          app: p.app || (prev && prev.app) || SERVICE,
          endpoints: Array.isArray(p.endpoints) ? p.endpoints.slice(0, 8)
            : (prev && prev.endpoints) || [],
          capabilities: Array.isArray(p.capabilities) ? p.capabilities.slice(0, 8)
            : (prev && prev.capabilities) || [],
          ts: ts,
          uidFrom: uid,
          opId: p._op || ''
        };
        if (newer(prev)) state.devices[du] = d;
        break;

      case 'sensor.set':
        key = String(p.key || p.name || '').slice(0, 40);
        if (!key) return;
        d = { key: key, value: p.value, ts: ts, uid: uid, opId: p._op || '' };
        if (p.distance_mm != null) d.distance_mm = p.distance_mm;
        if (p.targets != null) d.targets = p.targets;
        if (p.count != null) d.count = p.count;
        if (Array.isArray(p.track)) d.track = p.track;
        if (newer(state.sensors[key])) state.sensors[key] = d;
        break;

      case 'hardware.set':
        id = String(p.id || '').slice(0, 64);
        if (!id) return;
        d = {
          id: id,
          deviceUid: String(p.deviceUid || '').slice(0, 64),
          kind: String(p.kind || 'serial').slice(0, 32),
          name: String(p.name || '').slice(0, 80),
          params: (p.params && typeof p.params === 'object') ? p.params : {},
          ts: ts, uid: uid, opId: p._op || ''
        };
        if (newer(state.hardware[id])) state.hardware[id] = d;
        break;

      case 'hardware.delete':
        id = String(p.id || '').slice(0, 64);
        if (!id) return;
        if (newer(state.hardware[id])) delete state.hardware[id];
        break;

      case 'device.fullscreen':
        du = String(p.deviceUid || '').slice(0, 64);
        if (!du) return;
        prev = state.fullscreen && state.fullscreen.deviceUid ? state.fullscreen : null;
        d = { deviceUid: du, by: uid, ts: ts, uid: uid, opId: p._op || '' };
        if (newer(prev)) state.fullscreen = d;
        break;

      case 'device.fullscreen.exit':
        du = String(p.deviceUid || '').slice(0, 64);
        if (du && state.fullscreen && state.fullscreen.deviceUid === du &&
            ts >= (state.fullscreen.ts || 0)) state.fullscreen = {};
        break;

      case 'map.providers.set':
        // 只同步顺序与开关；Key 永远留在本机，不进事件流
        d = {
          order: Array.isArray(p.order) ? p.order.slice(0, 16) : [],
          enabled: (p.enabled && typeof p.enabled === 'object') ? p.enabled : {},
          ts: ts, uid: uid, opId: p._op || ''
        };
        if (d.order.length && newer(state.mapProviders)) state.mapProviders = d;
        break;

      case 'fonts.manifest.set':
        // 只同步「目录」（家族/变体/文件名），不传 11MB 字体二进制。
        // 字体文件随软件分发，各端用同一份 ID 解析同一套字形。
        if (p.manifest && Array.isArray(p.manifest.families) && newer(state.fonts)) {
          state.fonts = { manifest: p.manifest, ts: ts, uid: uid, opId: p._op || '' };
        }
        break;
    }
  }

  /* ---------- 本地写入 + 离线 outbox ---------- */
  var seq = 0;
  function publish(kind, payload) {
    var opId = TS.uid + ':' + (++seq) + ':' + Date.now().toString(36);
    var p = {};
    Object.keys(payload || {}).forEach(function (k) { p[k] = payload[k]; });
    p._op = opId;
    var e = { kind: kind, uid: TS.uid, payload: p, ts: Math.floor(Date.now() / 1000) };
    applyEvent(e, true);
    queue.push(e);
    while (queue.length > 300) {
      var i = queue.findIndex(function (x) { return x.kind === 'device.heartbeat'; });
      if (i < 0) queue.shift(); else queue.splice(i, 1);
    }
    persist();
    emit('change', { kind: kind, opId: opId });
    flush();
    return opId;
  }

  var flushing = false, retryTimer = 0;
  function flush() {
    if (flushing) return;
    flushing = true;
    (function step() {
      if (!queue.length) { flushing = false; return; }
      var e = queue[0];
      TS.send(e.kind, e.payload, { group: GROUP })
        .then(function (ok) {
          if (ok) { queue.shift(); persist(); setTimeout(step, 0); }
          else { flushing = false; scheduleRetry(); }
        })
        .catch(function () { flushing = false; scheduleRetry(); });
    })();
  }
  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(flush, 5000);
  }

  /* ---------- 增量回放 ---------- */
  var pulling = false;
  function pull() {
    if (pulling) return Promise.resolve(false);
    pulling = true;
    var since = state.meta.since || 0;
    var offline = false;
    function loop() {
      return TS.state({ group: GROUP, since: since, limit: CFG.get('maxEventsPerPull') })
        .then(function (r) {
          if (!r || r.offline) { offline = true; return; }
          var evs = Array.isArray(r.events) ? r.events : [];
          evs.forEach(applyEvent);
          var next = Number(r.next) || since;
          if (next <= since && evs.length) return;    // 游标没前进，防死循环
          since = next;
          if (r.hasMore) return loop();
        });
    }
    return loop().catch(function () { offline = true; }).then(function () {
      state.meta.since = since;
      persist();
      emit('sync', { offline: offline, since: since });
      if (!offline) emit('change', { kind: 'sync' });
      pulling = false;
      if (!offline) flush();
      return !offline;
    });
  }

  /* ---------- 设备在线 ---------- */
  function devicePayload() {
    var c = CFG.get();
    var eps = [CFG.nodeBase()];
    (Array.isArray(c.endpoints) ? c.endpoints : []).forEach(function (x) {
      if (x && eps.indexOf(x) < 0) eps.push(x);
    });
    return {
      uid: TS.uid,
      name: CFG.deviceName(),
      role: c.role,
      app: c.service,
      endpoints: eps.slice(0, 8)
    };
  }
  function hello() {
    var p = devicePayload();
    p.capabilities = ['control', 'display'];
    return publish('device.hello', p);
  }
  function beat() { return publish('device.heartbeat', devicePayload()); }

  /* ---------- 换组 / 重建 ---------- */
  function resync(group) {
    GROUP = String(group || CFG.get('group'));
    CFG.set('group', GROUP);
    setKeys();
    load();
    hello();
    emit('change', { kind: 'resync' });
    return pull();
  }

  window.CastboardStore = {
    get: function () { return state; },
    layouts: function () {
      return Object.keys(state.layouts).map(function (k) { return state.layouts[k]; })
        .filter(function (x) { return !x.deleted; });
    },
    devices: function () {
      return Object.keys(state.devices).map(function (k) { return state.devices[k]; });
    },
    bindings: function () { return state.bindings; },
    bindingFor: function (uid) { return state.bindings[uid] || null; },
    sensors: function () { return state.sensors; },
    fonts: function () { return state.fonts; },
    hardware: function () {
      return Object.keys(state.hardware).map(function (k) { return state.hardware[k]; });
    },
    hardwareFor: function (deviceUid) {
      return Object.keys(state.hardware).map(function (k) { return state.hardware[k]; })
        .filter(function (h) { return h.deviceUid === deviceUid; });
    },
    fullscreen: function () { return state.fullscreen; },
    mapProviders: function () { return state.mapProviders; },
    publish: publish,
    pull: pull,
    flush: flush,
    hello: hello,
    resync: resync,
    on: function (name, fn) { window.addEventListener('castboard:' + name, fn); },
    pending: function () { return queue.length; },
    reset: function () { state = empty(); queue = []; persist(); emit('change', { kind: 'reset' }); }
  };

  load();
  hello();
  setInterval(beat, CFG.get('heartbeatMs'));
  setInterval(function () { pull(); }, CFG.get('pullMs'));
  window.addEventListener('online', function () { flush(); pull(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) pull(); });

  // 主界面窗口与镜子窗口是两个独立 CEF 浏览器，但共用同一 localStorage。
  // 用 storage 事件让「拖入控件 / 改属性」在另一个窗口里立刻生效，
  // 不必等 5 秒的 pull 轮询。只合并共享状态，不碰本机 outbox。
  window.addEventListener('storage', function (e) {
    if (!e.key || e.key !== STATE_KEY || !e.newValue) return;
    try {
      var o = JSON.parse(e.newValue);
      if (!o || !o.layouts || !o.bindings || !o.meta) return;
      var localMeta = state.meta, localQueue = queue;
      var incomingApplied = (o.meta && o.meta.applied) || {};
      state = o;
      state.meta = localMeta;                 // 保留本机 since，避免游标倒退
      Object.keys(incomingApplied).forEach(function (k) { state.meta.applied[k] = 1; });
      ['layouts', 'devices', 'bindings', 'sensors', 'hardware', 'fullscreen', 'mapProviders']
        .forEach(function (k) { if (!state[k]) state[k] = {}; });
      if (!state.fonts) state.fonts = null;
      queue = localQueue;
      emit('change', { kind: 'storage' });
    } catch (err) { /* 忽略损坏的快照 */ }
  });

  pull();
})();
