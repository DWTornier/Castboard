/* ============================================================
   Castboard · 全屏 Dashboard 指令

   浏览器要求 requestFullscreen() 必须由用户手势触发：
     - 本机点「全屏展示」→ 直接用这次点击的手势进入；
     - 别的设备发来指令 → 本机弹一个确认卡，点一下才进入（友好且合规）；
     - ESC 退出全屏 → fullscreenchange 自动发布 device.fullscreen.exit，
       其他设备同步退出。
   ============================================================ */
(function () {
  'use strict';

  var store = window.CastboardStore;
  var TS = window.TornierService || { uid: 'v-local' };
  var prompt = null, selfEnteredAt = 0, wasTarget = false;

  function ensurePrompt() {
    if (prompt || !document.createElement) return prompt;
    prompt = document.createElement('div');
    prompt.id = 'cbFsPrompt';
    var msg = document.createElement('span');
    msg.id = 'cbFsMsg';
    var btn = document.createElement('button');
    btn.id = 'cbFsGo';
    btn.textContent = '进入全屏';
    btn.addEventListener('click', function () {
      selfEnteredAt = Date.now();
      enter().catch(function (e) { msg.textContent = '无法进入全屏：' + e.message; });
      hide();
    });
    var no = document.createElement('button');
    no.textContent = '忽略';
    no.style.background = 'transparent';
    no.style.color = 'inherit';
    no.addEventListener('click', hide);
    prompt.appendChild(msg); prompt.appendChild(btn); prompt.appendChild(no);
    if (document.body && document.body.appendChild) document.body.appendChild(prompt);
    return prompt;
  }
  function show(by) {
    var p = ensurePrompt();
    if (!p) return;
    var m = document.getElementById('cbFsMsg');
    if (m) m.textContent = '设备 ' + String(by || '其他设备').slice(0, 18) + ' 请求本机展示 Dashboard';
    if (p.classList && p.classList.add) p.classList.add('on');
  }
  function hide() {
    if (prompt && prompt.classList && prompt.classList.remove) prompt.classList.remove('on');
  }
  function enter() {
    var el = document.documentElement;
    if (!el || !el.requestFullscreen) return Promise.reject(new Error('浏览器不支持 Fullscreen API'));
    return el.requestFullscreen();
  }

  function request(deviceUid, localGesture) {
    var self = deviceUid === TS.uid;
    if (self && localGesture) {
      selfEnteredAt = Date.now();
      enter().catch(function () { show(TS.uid); });
    }
    store.publish('device.fullscreen', { deviceUid: deviceUid, by: TS.uid });
  }
  function exit() {
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen();
    store.publish('device.fullscreen.exit', { deviceUid: TS.uid });
  }

  window.CastboardFullscreen = {
    request: request,
    exit: exit,
    isFullscreen: function () { return !!document.fullscreenElement; }
  };

  store.on('change', function () {
    var f = store.fullscreen();
    if (f && f.deviceUid === TS.uid) {
      wasTarget = true;
      if (document.fullscreenElement) { hide(); return; }
      if (Date.now() - selfEnteredAt < 3000) return;   // 本机刚用手势进入，别再弹卡
      show(f.by);
    } else {
      wasTarget = false;
      hide();
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen();
    }
  });

  document.addEventListener('fullscreenchange', function () {
    if (document.fullscreenElement) { hide(); return; }
    hide();
    if (wasTarget) {
      wasTarget = false;
      store.publish('device.fullscreen.exit', { deviceUid: TS.uid });
    }
  });
})();
