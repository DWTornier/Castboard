/* ============================================================
   Castboard · Layout → 展示（全屏窗口 / 演示屏）
   把本机绑定的 Layout 交给 layout-runtime（控件库渲染）。
   没有绑定 Layout 时用内置默认布局兜底，绝不显示一片空白。
   制作器打开时暂停自动 apply；每秒 tick 一次刷新时钟/雷达等控件；
   收到 castboard:route 时把路线喂给地图控件。
   ============================================================ */
(function () {
  'use strict';

  var store = window.CastboardStore;
  var runtime = window.CastboardLayoutRuntime;
  var TS = window.TornierService || { uid: 'v-local' };
  var lastSig = '';

  function currentLayout() {
    var b = store.bindingFor(TS.uid);
    var l = b && store.get().layouts[b.layoutId];
    if (l && !l.deleted) return l;
    // 兜底：任何一台机器第一次开机、或绑定被误删时，至少显示默认布局
    return { id: '__defaults__', name: 'Default', json: runtime.defaults(), ts: 0 };
  }

  function apply(force) {
    if (!force && window.CastboardStudio && window.CastboardStudio.isOpen()) return;
    var l = currentLayout();
    var sensors = store.sensors();
    var sig = JSON.stringify({ id: l.id, ts: l.ts, json: l.json, sensors: sensors });
    if (!force && sig === lastSig) return;
    lastSig = sig;
    runtime.apply(l.json, sensors);
  }

  window.addEventListener('castboard:change', function () { apply(false); });
  window.addEventListener('castboard:sync', function () { apply(false); });
  window.addEventListener('castboard:editorclose', function () { apply(true); });
  window.addEventListener('castboard:fonts', function () { apply(true); });
  window.addEventListener('castboard:route', function (e) {
    runtime.setRoute(e.detail);
    runtime.tick();
  });

  setInterval(function () { runtime.tick(); }, 1000);
  apply(true);
})();
