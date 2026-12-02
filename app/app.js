/* ============================================================
   Castboard · 视图引导
   URL 决定视图：/?mirror=1 → 只渲染镜子；否则 → 只渲染主界面（设备 + 制作器）。
   宿主（CefSharp）开两个独立窗口：主界面窗口 + 无边框全屏镜子窗口。
   ============================================================ */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var store = window.CastboardStore;
  var studio = window.CastboardStudio;
  var H = window.CastboardHost;
  var TS = window.TornierService || { uid: 'v-local' };

  var isMirror = /[?&]mirror=1/.test(location.search);
  document.body.classList.add(isMirror ? 'view-mirror' : 'view-client');

  function fit() {
    var s = Math.min(window.innerWidth / 1080, window.innerHeight / 1920);
    document.documentElement.style.setProperty('--mirror-scale', s.toFixed(5));
  }
  window.addEventListener('resize', fit);
  fit();

  // 镜子视图：只渲染 Layout，不初始化任何主界面 UI
  if (isMirror) { return; }

  // ---- 以下仅主界面 ----
  // 右上角：镜子模式 / 最小化 / 最大化 / 关闭
  $('clMirror').addEventListener('click', function () { window.CastboardFullscreen.request(TS.uid); });
  $('clMin').addEventListener('click', function () { H.call('minimize'); });
  $('clMax').addEventListener('click', function () { H.call('toggleMaximize'); });
  $('clClose').addEventListener('click', function () {
    if (H.available()) H.call('close'); else window.close();
  });

  // 宿主回调：最大化状态变化时切换图标与提示（与原主题一致：.revert.max = 可最大化）
  window.CastboardWindowState = function (maximized) {
    var b = $('clMax');
    b.classList.toggle('max', !maximized);
    b.setAttribute('data-tip', maximized ? '还原' : '最大化');
  };

  // 无边框窗口：按住标题栏空白处拖动；双击切换最大化
  var top = document.querySelector('.cl-top');
  top.addEventListener('mousedown', function (e) {
    if (e.button !== 0 || e.detail > 1) return;
    if (e.target.closest('button,input,select,textarea,a')) return;
    H.call('beginDrag');
  });
  top.addEventListener('dblclick', function (e) {
    if (e.target.closest('button,input,select,textarea,a')) return;
    H.call('toggleMaximize');
  });

  // 涟漪（移植自 material-you-theme-netease/src/ripple.js）
  var RIPPLE = '.cl-winctrl .icn, .dv-foot .icn, .dv-nav-item, .btn, .st-pal-btn, .dv-menu-item, .dv-enum-item';
  document.addEventListener('pointerdown', function (e) {
    if (e.button >= 3) return;
    var target = e.target.closest && e.target.closest(RIPPLE);
    if (!target) return;
    if (e.target.closest('.dv-caret') && target.classList.contains('dv-nav-item')) target = e.target.closest('.dv-caret');
    addRipple(e, target);
  });
  function addRipple(e, target) {
    if (getComputedStyle(target).position === 'static') target.style.position = 'relative';
    var host = target.querySelector(':scope > .md-ripple-host');
    if (!host) {
      host = document.createElement('span');
      host.className = 'md-ripple-host';
      target.appendChild(host);
    }
    var ripple = document.createElement('span');
    ripple.className = 'md-ripple';
    var rect = target.getBoundingClientRect();
    var diagonal = Math.sqrt(rect.width * rect.width + rect.height * rect.height);
    var ox = e.clientX - rect.left, oy = e.clientY - rect.top;
    var maxd = Math.ceil(2 * Math.sqrt(Math.max(ox * ox + oy * oy, Math.pow(rect.width - ox, 2) + oy * oy,
      Math.pow(rect.width - ox, 2) + Math.pow(rect.height - oy, 2), ox * ox + Math.pow(rect.height - oy, 2))));
    ripple.style.width = '0px'; ripple.style.height = '0px';
    ripple.style.left = ox + 'px'; ripple.style.top = oy + 'px';
    host.appendChild(ripple);

    var d = 0, speed = 0.75 * (diagonal / 200), opacity = 1, status = 'hold', lastTime = null;
    function onUp() {
      speed = 1.2 * (diagonal / 200);
      status = 'release';
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('mouseout', onUp);
    }
    document.addEventListener('pointerup', onUp);
    document.addEventListener('mouseout', onUp);
    function frame(time) {
      var delta = time - (lastTime == null ? time : lastTime);
      lastTime = time;
      d += speed * delta;
      ripple.style.width = d + 'px'; ripple.style.height = d + 'px';
      if ((status === 'release' && d >= maxd * 0.7) || (status === 'hold' && d >= maxd * 0.9)) {
        opacity -= 0.005 * delta;
        ripple.style.opacity = Math.max(opacity, 0);
        if (opacity <= 0) { onUp(); ripple.remove(); return; }
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  var bound = store.bindingFor(TS.uid);
  var layout = bound && store.get().layouts[bound.layoutId];
  studio.open(layout ? { id: layout.id, name: layout.name, json: layout.json } : null, function (name, json) {
    var id = (layout && layout.id) || ('L-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6));
    store.publish('layout.set', { id: id, name: name, json: json });
    store.publish('layout.bind', { layoutId: id, deviceUid: TS.uid });
    layout = store.get().layouts[id];
  });
})();
