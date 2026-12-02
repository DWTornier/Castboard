/* ============================================================
   Castboard · 运行配置（LAN-first，零部署）

   必须先于 service/tornier-service.js 加载：它会把 service / group /
   endpoint 写到 window.TORNIER_SERVICE_*，供 SDK 初始化时读取。

   默认连本机 castboard-node.mjs（http://127.0.0.1:8787）。
   若页面就是由节点托管的（端口相同），自动用同源，连 CORS 都不需要。
   仍可把端点改回 TornierService 云端，作为跨网段/远程的备选。
   ============================================================ */
(function () {
  'use strict';

  var LS = 'castboard.config.v1';
  var DEFAULTS = {
    service: 'tornier-mirror',
    group: 'home:default',
    nodeHost: '127.0.0.1',
    nodePort: 8787,
    endpoint: '',                // 空 = 自动指向本机节点 /castboard/event
    deviceName: '',
    role: 'both',                // controller | display | both
    endpoints: [],               // 额外可直连地址（跨网段时手工填）
    preferredController: '',
    pullMs: 5000,
    heartbeatMs: 30000,
    controllerTtlMs: 300000,
    maxEventsPerPull: 500
  };

  var cfg = JSON.parse(JSON.stringify(DEFAULTS));
  try {
    var raw = localStorage.getItem(LS);
    if (raw) {
      var saved = JSON.parse(raw);
      Object.keys(DEFAULTS).forEach(function (k) {
        if (saved[k] !== undefined && saved[k] !== null) cfg[k] = saved[k];
      });
    }
  } catch (e) { /* 配置损坏时用默认值 */ }

  function nodeBase() {
    var p = parseInt(cfg.nodePort, 10) || 8787;
    if (location.port && parseInt(location.port, 10) === p) return location.origin;
    return 'http://' + (cfg.nodeHost || '127.0.0.1') + ':' + p;
  }
  function defaultEndpoint() { return nodeBase() + '/castboard/event'; }
  if (!cfg.endpoint) cfg.endpoint = defaultEndpoint();

  function save() {
    try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch (e) { }
  }
  function set(k, v) {
    cfg[k] = v;
    if (k === 'nodeHost' || k === 'nodePort') cfg.endpoint = defaultEndpoint();
    save();
    if (window.TornierService) {
      if (k === 'group') window.TornierService.setGroup(v);
      if ((k === 'endpoint' || k === 'nodeHost' || k === 'nodePort') && window.TornierService.setEndpoint) {
        window.TornierService.setEndpoint(cfg.endpoint || defaultEndpoint());
      }
    }
    window.CASTBOARD_NODE_BASE = nodeBase();
  }

  window.CastboardConfig = {
    defaults: DEFAULTS,
    get: function (k) { return k === undefined ? cfg : cfg[k]; },
    set: set,
    save: save,
    nodeBase: nodeBase,
    defaultEndpoint: defaultEndpoint,
    deviceName: function () {
      if (cfg.deviceName) return cfg.deviceName;
      var uid = window.TornierService ? window.TornierService.uid : 'local';
      return 'CASTBOARD ' + String(uid).slice(-6).toUpperCase();
    }
  };

  window.CASTBOARD_NODE_BASE = nodeBase();
  window.TORNIER_SERVICE_KEY = cfg.service;
  window.TORNIER_SERVICE_GROUP = cfg.group;
  window.TORNIER_SERVICE_ENDPOINT = cfg.endpoint;

  /* ---------- 宿主桥（CefSharp 异步绑定） ----------
     宿主开了 Legacy 绑定时 window.CastboardNative 页面加载前就在；
     否则用 CefSharp.BindObjectAsync 兜底。方法调用都返回 Promise。 */
  var nativeReady = null;
  function native() {
    if (window.CastboardNative) return Promise.resolve(window.CastboardNative);
    if (!nativeReady) {
      nativeReady = (window.CefSharp && window.CefSharp.BindObjectAsync)
        ? window.CefSharp.BindObjectAsync('CastboardNative')
            .then(function () { return window.CastboardNative || null; })
            .catch(function () { return null; })
        : Promise.resolve(null);
    }
    return nativeReady;
  }
  window.CastboardHost = {
    available: function () { return !!(window.CastboardNative || window.CefSharp); },
    call: function (method) {
      var args = Array.prototype.slice.call(arguments, 1);
      return native().then(function (n) {
        if (!n || typeof n[method] !== 'function') return undefined;
        return n[method].apply(n, args);
      }).catch(function () { return undefined; });
    }
  };
  native();
})();
