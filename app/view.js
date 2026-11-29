/* ============================================================
   Castboard · Layout → 前端
   把本机绑定的 Layout 交给 layout-runtime；网格编辑器打开时暂停自动 apply，
   关闭时强制恢复一次。传感器状态变化也会触发规则重算。
   ============================================================ */
(function () {
  'use strict';

  var store = window.CastboardStore;
  var runtime = window.CastboardLayoutRuntime;
  var theme = window.CastboardTheme;
  var TS = window.TornierService || { uid: 'v-local' };
  var lastSig = '';

  function apply(force) {
    if (!force && window.CastboardLayoutEditor && window.CastboardLayoutEditor.isOpen()) return;
    var b = store.bindingFor(TS.uid);
    var l = b && store.get().layouts[b.layoutId];
    if (!l || l.deleted) {
      runtime.restore();
      if (theme) theme.setSeed(theme.defaultSeed);
      lastSig = '';
      return;
    }
    var sensors = store.sensors();
    var sig = JSON.stringify({ id: b.layoutId, ts: l.ts, json: l.json, sensors: sensors });
    if (!force && sig === lastSig) return;
    lastSig = sig;
    runtime.apply(l.json, sensors);
  }

  window.addEventListener('castboard:change', function () { apply(false); });
  window.addEventListener('castboard:sync', function () { apply(false); });
  window.addEventListener('castboard:editorclose', function () { apply(true); });
  apply(true);
})();
