/* ============================================================
   Castboard · 局域网发现

   零部署模式：每台设备跑一个 castboard-node.mjs，节点之间用 UDP 广播
   互相发现，事件通过 HTTP gossip 同步。客户端只跟「自己的节点」说话，
   由节点负责找出所有可用的局域网 Castboards。

   跨网段（多个 WiFi / AP 隔离）时广播到不了，节点支持：
     - 手动加一次对方地址（管理面板「添加局域网设备」）
     - 节点间互传 peer 列表，连上一台就自动认识整张网

   「有效控制端」仍是应用层判定：同 service + 非本机 + control 角色 +
   TTL 内有心跳；直连探测只是加速，失败一律回落事件流。
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.CastboardConfig;
  var store = window.CastboardStore;
  var TS = window.TornierService || { uid: 'v-local' };

  var current = { uid: '', device: null, mode: 'none', endpoint: '', checkedAt: 0, candidates: 0, peers: 0 };
  var peers = [], peersBusy = false, offline = false;
  var timer = 0;

  function emit(name, detail) {
    try { window.dispatchEvent(new CustomEvent('castboard:' + name, { detail: detail || {} })); }
    catch (e) { }
  }
  function getJson(url, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var t = setTimeout(function () {
        if (done) return;
        done = true; if (ctl) ctl.abort(); reject(new Error('timeout'));
      }, ms || 1500);
      var opt = ctl ? { signal: ctl.signal, mode: 'cors' } : { mode: 'cors' };
      fetch(url, opt).then(function (r) {
        if (done) return;
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (j) {
        if (done) return;
        done = true; clearTimeout(t); resolve(j);
      }).catch(function (e) {
        if (done) return;
        done = true; clearTimeout(t); reject(e);
      });
    });
  }
  function allowed(url) {
    return !(location.protocol === 'https:' && /^http:\/\//i.test(url)); // 混合内容
  }

  function fresh(d) {
    return (Date.now() / 1000 - (Number(d.ts) || 0)) <= (CFG.get('controllerTtlMs') / 1000);
  }
  function canControl(d) {
    var role = d.role || 'both';
    return role === 'controller' || role === 'both' ||
      (Array.isArray(d.capabilities) && d.capabilities.indexOf('control') >= 0);
  }
  function candidates() {
    return store.devices().filter(function (d) {
      return d.uid !== TS.uid && fresh(d) && canControl(d) &&
        (!d.app || d.app === CFG.get('service'));
    });
  }

  /* ---------- 本机节点的 peer 列表 ---------- */
  function nodeUrl(tail) { return CFG.nodeBase().replace(/\/$/, '') + (tail || ''); }
  async function fetchPeers() {
    if (peersBusy) return peers;
    peersBusy = true;
    try {
      var r = await getJson(nodeUrl('/castboard/peers'), 2000);
      offline = false;
      peers = Array.isArray(r.peers) ? r.peers : [];
      await Promise.all(peers.map(async function (p) {
        if (!p.url || !allowed(p.url)) return;
        try {
          var w = await getJson(String(p.url).replace(/\/$/, '') + '/castboard/who', 1200);
          if (w.nodeId && w.nodeId !== r.self.nodeId) {
            p.uid = w.uid || p.uid;
            p.nodeId = w.nodeId;
            p.name = w.name || p.name;
            p.online = true;
          }
        } catch (e) { p.online = false; }
      }));
    } catch (e) {
      peers = [];
      offline = true;
    }
    peersBusy = false;
    emit('peers', { peers: peers, offline: offline });
    return peers;
  }
  async function addPeer(url) {
    try {
      var r = await fetch(nodeUrl('/castboard/peers'), {
        method: 'POST', mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url, group: CFG.get('group') })
      }).then(function (x) { return x.json(); });
      if (r && r.peers) peers = r.peers;
      emit('peers', { peers: peers, offline: false });
      await fetchPeers();
      return true;
    } catch (e) { return false; }
  }
  async function removePeer(url) {
    try {
      await fetch(nodeUrl('/castboard/peers'), {
        method: 'DELETE', mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url })
      });
      return fetchPeers();
    } catch (e) { return peers; }
  }

  /* ---------- 可选直连探测 ---------- */
  function probeUrl(ep) {
    var s = String(ep || '').replace(/\/$/, '');
    if (!s) return '';
    return (/^https?:\/\//i.test(s) ? s : 'http://' + s) + '/castboard/who';
  }
  async function probe(d) {
    var eps = Array.isArray(d.endpoints) ? d.endpoints : [];
    for (var i = 0; i < eps.length; i++) {
      var url = probeUrl(eps[i]);
      if (!allowed(url)) continue;
      try {
        var j = await getJson(url, 1200);
        var same = (j.uid && j.uid === d.uid) || j.nodeId;
        var okGroup = !j.group || j.group === CFG.get('group');
        var okService = !j.service || j.service === CFG.get('service');
        if (same && okGroup && okService) {
          return { mode: 'lan', endpoint: String(eps[i]).replace(/\/$/, ''), reply: j };
        }
      } catch (e) { }
    }
    return null;
  }

  async function refresh() {
    await fetchPeers();
    var list = candidates().sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    var preferred = CFG.get('preferredController');
    var chosen = (preferred && list.filter(function (d) { return d.uid === preferred; })[0]) || list[0] || null;

    var next = {
      uid: '', device: null, mode: 'none', endpoint: '',
      checkedAt: Date.now(), candidates: list.length, peers: peers.length, offline: offline
    };
    if (chosen) {
      next.uid = chosen.uid;
      next.device = chosen;
      next.mode = 'cloud';
      var hit = await probe(chosen);
      if (hit) { next.mode = 'lan'; next.endpoint = hit.endpoint; }
    }
    var changed = next.uid !== current.uid || next.mode !== current.mode ||
      next.endpoint !== current.endpoint || next.peers !== current.peers;
    current = next;
    emit('controller', current);
    if (changed) emit('controllerchange', current);
    return current;
  }

  window.CastboardDiscovery = {
    refresh: refresh,
    current: function () { return current; },
    candidates: candidates,
    peers: function () { return peers; },
    addPeer: addPeer,
    removePeer: removePeer,
    nodeOffline: function () { return offline; },
    stop: function () { clearInterval(timer); }
  };

  refresh();
  store.on('change', function () { refresh(); });
  store.on('sync', function () { refresh(); });
  window.addEventListener('online', function () { refresh(); });
  timer = setInterval(refresh, 15000);
})();
