/* ============================================================
   Castboard · 镜子模式状态机
   「进入全屏」= 镜子模式：宿主（CefSharp）打开独立的无边框全屏镜子窗口；
   ESC = 发布 fullscreen.exit 并关闭镜子窗口。和主界面「最大化」完全无关。
   无宿主（纯网页预览）时退化为同窗口 view 切换。
   只在全屏指令「发生变化」时动作，启动时不重放历史指令。
   ============================================================ */
(function () {
  'use strict';

  var store = window.CastboardStore;
  var TS = window.TornierService || { uid: 'v-local' };
  var H = window.CastboardHost;

  function enterMirror() {
    if (H && H.available()) { H.call('enterFullscreen'); return; }
    document.body.classList.remove('view-client');
    document.body.classList.add('view-mirror');
  }
  function exitMirror() {
    if (H && H.available()) { H.call('exitFullscreen'); return; }
    document.body.classList.add('view-client');
    document.body.classList.remove('view-mirror');
  }
  function isMirror() { return document.body.classList.contains('view-mirror'); }
  function activeFor(f) { return !!(f && f.deviceUid === TS.uid); }

  var last = activeFor(store.fullscreen());

  function exit() {
    last = false;
    store.publish('device.fullscreen.exit', { deviceUid: TS.uid });
    exitMirror();
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && isMirror()) exit();
  });

  store.on('change', function () {
    var now = activeFor(store.fullscreen());
    if (now === last) return;
    last = now;
    if (now) enterMirror(); else exitMirror();
  });

  window.CastboardFullscreen = {
    request: function (deviceUid) {
      var du = deviceUid || TS.uid;
      store.publish('device.fullscreen', { deviceUid: du, by: TS.uid });
      if (du === TS.uid) { last = true; enterMirror(); }
    },
    exit: exit,
    isMirror: isMirror,
    enterMirror: enterMirror,
    exitMirror: exitMirror
  };
})();
