/* ============================================================
   Castboard · 设备侧栏（CodeBuddy 式左侧栏）
   每一行 = 一台设备（PC）；点 ▸ 展开显示它挂载的硬件。
   右键设备 → 添加硬件（枚举真实摄像头/麦克风/传感器，避开虚拟设备）。
   悬浮硬件 → 快速预览：摄像头实时画面 / 麦克风音量波形 / 雷达实时坐标。
   右侧常驻制作器（#stHost 挂载 CastboardStudio）。
   硬件清单走事件流 hardware.set / hardware.delete，跨机同步。
   ============================================================ */
(function () {
  'use strict';

  var store = window.CastboardStore;
  var CFG = window.CastboardConfig;
  var TS = window.TornierService || { uid: 'v-local' };
  var $ = function (id) { return document.getElementById(id); };

  /* ---------- 硬件种类注册表（新增种类：加一行 + 一个 preview） ---------- */
  var HW = {
    camera:      { label: '摄像头',       icon: 'videocam',    desc: '实时画面',  pvTitle: '实时画面', preview: previewCamera },
    microphone:  { label: '麦克风',       icon: 'mic',         desc: '音量波形',  pvTitle: '实时音频', preview: previewMic },
    presence:    { label: '人体存在雷达', icon: 'radar',       desc: '实时坐标',  pvTitle: '实时数据', preview: previewRadar },
    serial:      { label: '串口传感器',   icon: 'cable',       desc: '实时数值',  pvTitle: '实时数据', preview: previewSensor },
    temperature: { label: '温度',         icon: 'thermostat',  desc: '实时数值',  pvTitle: '实时数据', preview: previewSensor },
    humidity:    { label: '湿度',         icon: 'water_drop',  desc: '实时数值',  pvTitle: '实时数据', preview: previewSensor },
    light:       { label: '光照',         icon: 'light_mode',  desc: '实时数值',  pvTitle: '实时数据', preview: previewSensor },
    location:    { label: '定位',         icon: 'location_on', desc: '坐标/位置', pvTitle: '实时数据', preview: previewSensor }
  };

  /* ---------- 工具 ---------- */
  function el(tag, cls, kids) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    (kids || []).forEach(function (c) {
      if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }
  function icon(name, cls) {
    return el('span', 'material-symbols-rounded' + (cls ? ' ' + cls : ''), [name]);
  }
  function online(d) {
    return (Date.now() / 1000 - (Number(d.ts) || 0)) <= (CFG.get('controllerTtlMs') / 1000);
  }
  function isLocal(d) { return d.uid === TS.uid; }
  function hwType(h) { return HW[h.kind] || HW.serial; }
  function hardwareById(id) {
    var list = store.hardware();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  /* ---------- 状态 ---------- */
  var expanded = {};        // deviceUid -> true
  var lastSig = '';
  var pv = null, pvTimer = 0, pvCloseTimer = 0;
  var ctxEl = null, overlay = null;

  /* ============================================================
     预览实现
     ============================================================ */
  function previewCamera(params, host) {
    var vid = document.createElement('video');
    vid.autoplay = true; vid.muted = true; vid.playsInline = true;
    vid.style.cssText = 'width:100%;height:180px;object-fit:cover;border-radius:10px;background:#000;display:block;';
    host.appendChild(vid);
    var stream = null;
    function stop() { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      host.textContent = '';
      host.appendChild(el('div', 'dv-pv-err', ['当前环境不支持摄像头采集']));
      return stop;
    }
    var constraints = { video: { width: { ideal: 640 }, height: { ideal: 480 } } };
    if (params.deviceId) constraints.video.deviceId = { exact: params.deviceId };
    navigator.mediaDevices.getUserMedia(constraints)
      .then(function (s) { stream = s; vid.srcObject = s; })
      .catch(function (e) {
        host.textContent = '';
        host.appendChild(el('div', 'dv-pv-err', ['摄像头不可用：' + (e.name || e.message)]));
      });
    return stop;
  }

  function previewMic(params, host) {
    var canvas = document.createElement('canvas');
    canvas.width = 300; canvas.height = 90;
    canvas.style.cssText = 'width:100%;height:90px;display:block;border-radius:10px;';
    host.appendChild(canvas);
    var ctx = canvas.getContext('2d');
    var stream = null, ac = null, raf = 0;
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      if (ac) { try { ac.close(); } catch (e) {} }
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      host.textContent = '';
      host.appendChild(el('div', 'dv-pv-err', ['当前环境不支持麦克风采集']));
      return stop;
    }
    var constraints = { audio: {} };
    if (params.deviceId) constraints.audio = { deviceId: { exact: params.deviceId } };
    navigator.mediaDevices.getUserMedia(constraints)
      .then(function (s) {
        stream = s;
        ac = new (window.AudioContext || window.webkitAudioContext)();
        var src = ac.createMediaStreamSource(s);
        var an = ac.createAnalyser(); an.fftSize = 512; an.smoothingTimeConstant = 0.5;
        src.connect(an);
        var data = new Uint8Array(an.frequencyBinCount);
        function draw() {
          raf = requestAnimationFrame(draw);
          an.getByteTimeDomainData(data);
          var sum = 0;
          for (var i = 0; i < data.length; i++) { var v = (data[i] - 128) / 128; sum += v * v; }
          var rms = Math.sqrt(sum / data.length);
          var level = Math.min(1, rms * 2.6);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = 'rgba(255,255,255,.04)';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          var g = ctx.createLinearGradient(0, 0, canvas.width, 0);
          g.addColorStop(0, '#7ee2a0'); g.addColorStop(1, '#d0bcff');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, canvas.width * level, canvas.height);
          ctx.beginPath();
          for (var j = 0; j < data.length; j++) {
            var x = j / data.length * canvas.width;
            var y = canvas.height / 2 + (data[j] - 128) / 128 * (canvas.height / 2 - 2);
            if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = 'rgba(230,225,233,.85)'; ctx.lineWidth = 1.2; ctx.stroke();
        }
        draw();
      })
      .catch(function (e) {
        host.textContent = '';
        host.appendChild(el('div', 'dv-pv-err', ['麦克风不可用：' + (e.name || e.message)]));
      });
    return stop;
  }

  function previewSensor(params, host) {
    var key = params.sensorKey || 'presence';
    var box = el('div', 'dv-pv-sensor');
    host.appendChild(box);
    function draw() {
      var s = (store.sensors() || {})[key];
      box.innerHTML = '';
      var val = s ? String(s.value) : null;
      var label = val == null ? '暂无数据'
        : (val === 'home' ? '有人' : val === 'away' ? '无人' : val);
      var dot = el('span', 'dv-pv-dot ' + (val === 'home' ? 'on' : (val === 'away' ? 'off' : 'none')));
      var vline = el('div', 'dv-pv-val', [label]);
      box.appendChild(el('div', 'dv-pv-row', [dot, vline]));
      var meta = el('div', 'dv-pv-meta', []);
      if (s && s.distance_mm != null) meta.appendChild(el('span', null, ['距离 ' + s.distance_mm + ' mm']));
      if (s && s.targets != null) meta.appendChild(el('span', null, ['目标 ' + s.targets]));
      if (s && s.ts) {
        var d = new Date(Number(s.ts) * 1000);
        meta.appendChild(el('span', null, ['更新 ' + d.toLocaleTimeString('zh-CN', { hour12: false })]));
      }
      box.appendChild(meta);
    }
    draw();
    window.addEventListener('castboard:change', draw);
    return function () { window.removeEventListener('castboard:change', draw); };
  }

  // 雷达图：俯视视角，目标是常驻 DOM 元素，坐标变化时用 CSS transition 平滑移动（LD2450，X ±4m、Y 0~6m）
  // 所有颜色走主题变量（client.css 的 .dv-radar*），日间/夜间都不穿帮。
  function previewRadar(params, host) {
    var W = 300, H = 230;
    var RANGE_X = 6000, RANGE_Y = 6000;             // 量程（mm）：视场 ±60°，6m 处横向可达 ±5.2m
    var cx = W / 2, cy = H - 14;                    // 雷达在底部中央
    var scale = Math.min((H - 26) / RANGE_Y, (W / 2 - 8) / RANGE_X);
    var svgNS = 'http://www.w3.org/2000/svg';
    function sv(tag, attrs, cls) {
      var n = document.createElementNS(svgNS, tag);
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
      if (cls) n.setAttribute('class', cls);
      return n;
    }

    var wrap = el('div', 'dv-radar');
    wrap.style.width = W + 'px'; wrap.style.height = H + 'px';

    var R = RANGE_Y * scale;
    var svg = sv('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H }, 'dv-radar-grid');
    // LD2450 视场：方位 ±60°（共 120°）
    svg.appendChild(sv('path', {
      d: 'M ' + cx + ' ' + cy + ' L ' + (cx - 0.866 * R) + ' ' + (cy - 0.5 * R) +
         ' A ' + R + ' ' + R + ' 0 0 1 ' + (cx + 0.866 * R) + ' ' + (cy - 0.5 * R) + ' Z'
    }, 'fan'));
    for (var m = 1; m <= 6; m++) {
      var r = m * 1000 * scale;
      svg.appendChild(sv('circle', { cx: cx, cy: cy, r: r }, 'ring'));
      var t = sv('text', { x: cx + 4, y: cy - r - 3 }, 'tick');
      t.textContent = m + 'm';
      svg.appendChild(t);
    }
    svg.appendChild(sv('line', { x1: cx, y1: cy, x2: cx, y2: cy - R }, 'axis'));
    wrap.appendChild(svg);

    var origin = el('div', 'dv-radar-origin');
    origin.style.left = cx + 'px'; origin.style.top = cy + 'px';
    wrap.appendChild(origin);

    var empty = el('div', 'dv-radar-empty', ['无人']);
    empty.style.top = (cy - 2.5 * 1000 * scale) + 'px';
    wrap.appendChild(empty);

    // 目标池：最多 3 个目标，元素常驻，只改位置 → transition 才能生效
    var pool = [];
    for (var i = 0; i < 3; i++) {
      var dot = el('div', 'dv-radar-dot');
      var lbl = el('span', 'dv-radar-lbl');
      dot.appendChild(lbl);
      wrap.appendChild(dot);
      pool.push({ dot: dot, lbl: lbl });
    }

    function update() {
      var s = (store.sensors() || {})['presence'];
      var track = s && Array.isArray(s.track) ? s.track.slice(0, 3) : [];
      empty.style.display = track.length ? 'none' : '';
      pool.forEach(function (p, idx) {
        var tg = track[idx];
        if (!tg) { p.dot.classList.remove('on'); return; }
        var x = Number(tg.x) || 0, y = Number(tg.y) || 0;
        p.dot.style.transform = 'translate(' + (cx + x * scale) + 'px,' + (cy - y * scale) + 'px)';
        p.lbl.textContent = '(' + (x >= 0 ? '+' : '') + x + ', ' + y + ')';
        p.dot.classList.add('on');
      });
    }
    update();
    window.addEventListener('castboard:change', update);
    host.appendChild(wrap);
    return function () { window.removeEventListener('castboard:change', update); };
  }

  /* ============================================================
     预览弹层
     ============================================================ */
  function closePreview() {
    clearTimeout(pvTimer); clearTimeout(pvCloseTimer);
    if (pv) { try { pv.destroy(); } catch (e) {} pv = null; }
  }
  function openPreview(h, anchor) {
    closePreview();
    var t = hwType(h);
    var pop = el('div', 'dv-preview');
    pop.appendChild(el('div', 'dv-preview-head', [icon(t.icon), el('span', null, [t.pvTitle || '实时数据'])]));
    var body = el('div', 'dv-preview-body');
    pop.appendChild(body);
    document.body.appendChild(pop);
    var cleanup = t.preview ? t.preview(h.params || {}, body) : function () {};
    var r = anchor.getBoundingClientRect();
    var w = 324;
    var left = r.right + 12;
    if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 12);
    var top = Math.max(8, Math.min(r.top, window.innerHeight - 320));
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
    pop.addEventListener('mouseenter', function () { clearTimeout(pvCloseTimer); });
    pop.addEventListener('mouseleave', closePreview);
    pv = { destroy: function () { cleanup && cleanup(); pop.remove(); } };
  }
  function schedulePreview(h, anchor) {
    clearTimeout(pvTimer); clearTimeout(pvCloseTimer);
    pvTimer = setTimeout(function () { openPreview(h, anchor); }, 220);
  }
  function unschedulePreview() {
    clearTimeout(pvTimer);
    pvCloseTimer = setTimeout(closePreview, 200);
  }

  /* ============================================================
     右键菜单
     ============================================================ */
  function closeCtx() { if (ctxEl) { ctxEl.remove(); ctxEl = null; } }
  function positionMenu(m, x, y) {
    document.body.appendChild(m);
    var w = m.offsetWidth || 180, h = m.offsetHeight || 60;
    m.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
    m.style.top = Math.min(y, window.innerHeight - h - 8) + 'px';
  }
  function outsideClose(e) {
    if (ctxEl && !ctxEl.contains(e.target)) closeCtx();
  }
  function menuItem(label, fn) {
    var b = el('button', 'dv-menu-item');
    if (typeof label === 'string') b.textContent = label;
    else b.appendChild(label);
    b.addEventListener('click', function () { closeCtx(); fn(); });
    return b;
  }
  function openDeviceCtx(e, d) {
    e.preventDefault(); closeCtx(); closePreview();
    var m = el('div', 'dv-menu');
    m.appendChild(menuItem(el('span', null, [icon('add', 'dv-menu-ic'), ' 添加硬件']), function () { openAddHardware(d); }));
    m.appendChild(menuItem(el('span', null, [icon('open_in_full', 'dv-menu-ic'), ' 全屏展示（镜子）']), function () {
      if (window.CastboardFullscreen) window.CastboardFullscreen.request(d.uid);
    }));
    if (isLocal(d)) m.appendChild(el('div', 'dv-menu-note', ['本机 · ' + d.uid]));
    positionMenu(m, e.clientX, e.clientY);
    ctxEl = m;
    setTimeout(function () { document.addEventListener('click', outsideClose, { once: true }); }, 0);
  }
  function openHwCtx(e, h) {
    e.preventDefault(); closeCtx(); closePreview();
    var m = el('div', 'dv-menu');
    m.appendChild(menuItem(el('span', null, [icon('delete', 'dv-menu-ic'), ' 移除该硬件']), function () {
      store.publish('hardware.delete', { id: h.id });
    }));
    positionMenu(m, e.clientX, e.clientY);
    ctxEl = m;
    setTimeout(function () { document.addEventListener('click', outsideClose, { once: true }); }, 0);
  }

  /* ============================================================
     添加硬件（枚举真实设备）
     ============================================================ */
  function closeOverlay() { if (overlay) { overlay.remove(); overlay = null; } }
  function addHw(deviceUid, kind, name, params) {
    var id = 'hw-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    store.publish('hardware.set', { id: id, deviceUid: deviceUid, kind: kind, name: name, params: params || {} });
  }
  function section(iconName, text) { return el('div', 'dv-dialog-sec', [icon(iconName, 'dv-sec-ic'), ' ' + text]); }
  function enumDeviceBtn(label, fn) {
    var b = el('button', 'dv-enum-item');
    if (typeof label === 'string') b.textContent = label;
    else b.appendChild(label);
    b.addEventListener('click', fn);
    return b;
  }
  function openAddHardware(d) {
    closeOverlay();
    var local = isLocal(d);
    var ov = el('div', 'dv-overlay');
    var box = el('div', 'dv-dialog');
    box.appendChild(el('div', 'dv-dialog-head', ['添加硬件 — ' + (d.name || d.uid) + (local ? '（本机）' : '（远程）')]));
    var body = el('div', 'dv-dialog-body');
    var cancel = el('button', 'btn', ['取消']);
    cancel.addEventListener('click', closeOverlay);
    var actions = el('div', 'dv-dialog-actions', [cancel]);

    /* 摄像头 */
    body.appendChild(section('videocam', '摄像头'));
    if (local) {
      var camBox = el('div', 'dv-enum');
      body.appendChild(camBox);
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        camBox.appendChild(el('div', 'dv-muted', ['当前环境不支持枚举摄像头']));
      } else {
        navigator.mediaDevices.enumerateDevices().then(function (devs) {
          var cams = devs.filter(function (x) { return x.kind === 'videoinput'; });
          if (!cams.length) camBox.appendChild(el('div', 'dv-muted', ['未发现摄像头']));
          cams.forEach(function (c, i) {
            var lbl = c.label || ('摄像头 ' + (i + 1));
            camBox.appendChild(enumDeviceBtn(lbl, function () {
              addHw(d.uid, 'camera', lbl, { deviceId: c.deviceId });
              closeOverlay();
            }));
          });
        }).catch(function () {
          camBox.appendChild(el('div', 'dv-muted', ['枚举失败（需安全上下文且授权）']));
        });
      }
    } else {
      body.appendChild(el('div', 'dv-muted', ['远程设备的摄像头需在其本机添加并预览']));
    }

    /* 麦克风 */
    body.appendChild(section('mic', '麦克风'));
    if (local) {
      var micBox = el('div', 'dv-enum');
      body.appendChild(micBox);
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        micBox.appendChild(el('div', 'dv-muted', ['当前环境不支持枚举麦克风']));
      } else {
        navigator.mediaDevices.enumerateDevices().then(function (devs) {
          var mics = devs.filter(function (x) { return x.kind === 'audioinput'; });
          if (!mics.length) micBox.appendChild(el('div', 'dv-muted', ['未发现麦克风']));
          mics.forEach(function (m, i) {
            var lbl = m.label || ('麦克风 ' + (i + 1));
            micBox.appendChild(enumDeviceBtn(lbl, function () {
              addHw(d.uid, 'microphone', lbl, { deviceId: m.deviceId });
              closeOverlay();
            }));
          });
        }).catch(function () {
          micBox.appendChild(el('div', 'dv-muted', ['枚举失败']));
        });
      }
    } else {
      body.appendChild(el('div', 'dv-muted', ['远程设备的麦克风需在其本机添加并预览']));
    }

    /* 传感器 / 雷达 */
    body.appendChild(section('radar', '传感器 / 雷达'));
    body.appendChild(enumDeviceBtn('人体存在雷达（LD2450 · presence）', function () {
      addHw(d.uid, 'presence', '人体存在雷达', { sensorKey: 'presence' });
      closeOverlay();
    }));
    var keys = Object.keys(store.sensors() || {}).filter(function (k) { return k !== 'presence'; });
    keys.forEach(function (k) {
      body.appendChild(enumDeviceBtn('已发现传感器：' + k, function () {
        addHw(d.uid, 'serial', '传感器 ' + k, { sensorKey: k });
        closeOverlay();
      }));
    });
    var quick = [
      ['temperature', 'thermostat', '温度'],
      ['humidity', 'water_drop', '湿度'],
      ['light', 'light_mode', '光照'],
      ['location', 'location_on', '定位']
    ];
    var qrow = el('div', 'dv-quick');
    quick.forEach(function (q) {
      qrow.appendChild(enumDeviceBtn(el('span', null, [icon(q[1], 'dv-sec-ic'), ' ' + q[2]]), function () {
        addHw(d.uid, q[0], q[2], { sensorKey: q[0] });
        closeOverlay();
      }));
    });
    body.appendChild(qrow);

    var custom = el('div', 'dv-custom');
    var inp = el('input');
    inp.type = 'text'; inp.placeholder = '自定义传感器 key（如 co2 / pm25）';
    var go = enumDeviceBtn(el('span', null, [icon('add', 'dv-sec-ic'), ' 添加']), function () {
      var k = inp.value.trim(); if (!k) return;
      addHw(d.uid, 'serial', '传感器 ' + k, { sensorKey: k });
      closeOverlay();
    });
    custom.appendChild(inp); custom.appendChild(go);
    body.appendChild(custom);

    box.appendChild(body);
    box.appendChild(actions);
    ov.appendChild(box);
    document.body.appendChild(ov);
    overlay = ov;
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) closeOverlay(); });
  }

  /* ============================================================
     渲染
     ============================================================ */
  function updateSensorVal(badge, h) {
    var key = (h.params && h.params.sensorKey) || (h.kind === 'presence' ? 'presence' : h.kind);
    var s = (store.sensors() || {})[key];
    var val = s ? String(s.value) : null;
    var txt = val == null ? '—' : (val === 'home' ? '有人' : val === 'away' ? '无人' : val);
    badge.textContent = txt;
    badge.className = 'dv-hw-val ' + (val === 'home' ? 'on' : (val === 'away' ? 'off' : ''));
  }
  function updateSensorBadges() {
    var badges = document.querySelectorAll('.dv-hw-val');
    Array.prototype.forEach.call(badges, function (badge) {
      var h = hardwareById(badge.getAttribute('data-hwid'));
      if (h) updateSensorVal(badge, h);
    });
  }

  // 侧栏条目沿用 material-you-theme-netease 的 .g-sd .m-nav li a：
  // 高 40px、右侧胶囊圆角、文字从 45px 起、选中态 ::after 底色 + 加粗。
  function deviceRow(d) {
    var isOpen = !!expanded[d.uid];
    var row = el('div', 'dv-dev');
    var head = el('div', 'dv-nav-item dv-dev-head' + (isLocal(d) ? ' z-sel' : ''));
    head.title = (d.name || d.uid) + (isLocal(d) ? '（本机）' : '');
    var caret = el('button', 'dv-caret' + (isOpen ? ' open' : ''));
    caret.setAttribute('data-tip', isOpen ? '收起' : '展开');
    caret.appendChild(icon('chevron_right'));
    caret.addEventListener('click', function (e) {
      e.stopPropagation();
      expanded[d.uid] = !expanded[d.uid];
      render();
    });
    head.appendChild(caret);
    head.appendChild(el('span', 'dv-dev-name', [(d.name || d.uid) + (isLocal(d) ? '（本机）' : '')]));
    head.appendChild(el('span', 'dv-dot ' + (online(d) ? 'on' : 'off')));
    head.addEventListener('click', function () {
      expanded[d.uid] = !expanded[d.uid];
      render();
    });
    head.addEventListener('contextmenu', function (e) { openDeviceCtx(e, d); });
    row.appendChild(head);
    if (isOpen) {
      var hws = store.hardwareFor(d.uid);
      if (!hws.length) row.appendChild(el('div', 'dv-hint', ['右键此设备添加硬件']));
      hws.forEach(function (h) { row.appendChild(hardwareRow(h)); });
    }
    return row;
  }

  function hardwareRow(h) {
    var t = hwType(h);
    var row = el('div', 'dv-nav-item dv-hw');
    row.appendChild(icon(t.icon, 'dv-hw-icon'));
    row.appendChild(el('span', 'dv-hw-name', [h.name || t.label]));
    if (h.kind !== 'camera' && h.kind !== 'microphone') {
      var badge = el('span', 'dv-hw-val');
      badge.setAttribute('data-hwid', h.id);
      updateSensorVal(badge, h);
      row.appendChild(badge);
    }
    row.addEventListener('mouseenter', function () { schedulePreview(h, row); });
    row.addEventListener('mouseleave', unschedulePreview);
    row.addEventListener('contextmenu', function (e) { openHwCtx(e, h); });
    return row;
  }

  function dayNight() { return document.body.classList.contains('day'); }
  // 启动时恢复上次的日间/夜间偏好
  (function () { try { if (localStorage.getItem('castboard.day') === '1') document.body.classList.add('day'); } catch (e) {} })();
  function toggleDayNight(btn) {
    var day = document.body.classList.toggle('day');
    try { localStorage.setItem('castboard.day', day ? '1' : '0'); } catch (e) {}
    refreshModeBtn(btn);
  }
  function refreshModeBtn(mode) {
    mode.textContent = '';
    mode.appendChild(icon(dayNight() ? 'dark_mode' : 'light_mode'));
    mode.setAttribute('data-tip', dayNight() ? '切换到夜间模式' : '切换到日间模式');
  }
  function buildFoot() {
    var foot = el('div', 'dv-foot');
    var fs = el('button', 'icn');
    fs.setAttribute('data-tip', '进入全屏（镜子模式）');
    fs.appendChild(icon('fullscreen'));
    fs.addEventListener('click', function () {
      if (window.CastboardFullscreen) window.CastboardFullscreen.request(TS.uid);
    });
    var mode = el('button', 'icn');
    refreshModeBtn(mode);
    mode.addEventListener('click', function () { toggleDayNight(mode); });

    // 设置齿轮：右对齐（与左侧两个图标分开）
    var gear = el('button', 'icn dv-settings-btn');
    gear.id = 'dvSettings';
    gear.appendChild(icon('settings'));

    foot.appendChild(fs);
    foot.appendChild(mode);
    foot.appendChild(gear);
    return foot;
  }

  function render() {
    var root = $('pane-devices');
    if (!root) return;
    closePreview();

    // 先把已建好的制作器（#cbStudio）摘下来，重建侧栏后再挂回右侧
    var studio = document.getElementById('cbStudio');
    if (studio && studio.parentNode) studio.parentNode.removeChild(studio);

    root.innerHTML = '';
    root.className = 'pane dv-root';

    var side = el('div', 'dv-side');
    side.appendChild(el('h2', 'dv-head', ['设备', el('span', 'dv-count', [String(store.devices().length)])]));
    var tree = el('div', 'dv-tree');
    var ds = store.devices().sort(function (a, b) {
      if (isLocal(a) !== isLocal(b)) return isLocal(a) ? -1 : 1;
      return String(a.name || a.uid).localeCompare(String(b.name || b.uid));
    });
    if (!ds.length) tree.appendChild(el('div', 'dv-muted', ['暂无设备']));
    ds.forEach(function (d) { tree.appendChild(deviceRow(d)); });
    side.appendChild(tree);
    side.appendChild(buildFoot());
    root.appendChild(side);
    root.appendChild(buildResizer());

    var main = el('div', 'dv-main');
    var stHost = el('div');
    stHost.id = 'stHost';
    if (studio) stHost.appendChild(studio);
    main.appendChild(stHost);
    root.appendChild(main);
  }

  /* 侧栏与制作器之间的可拖动分隔条：宽度写进 --sidebar-width 并持久化 */
  function buildResizer() {
    var bar = el('div', 'dv-resizer');
    bar.setAttribute('data-tip', '拖动调整侧栏宽度');
    bar.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add('dragging');
      var startX = e.clientX;
      var startW = parseFloat(getComputedStyle(document.body).getPropertyValue('--sidebar-width')) || 240;
      function move(ev) {
        var w = Math.max(180, Math.min(480, startW + ev.clientX - startX));
        document.body.style.setProperty('--sidebar-width', w + 'px');
      }
      function up(ev) {
        bar.classList.remove('dragging');
        try { bar.releasePointerCapture(ev.pointerId); } catch (err) {}
        bar.removeEventListener('pointermove', move);
        bar.removeEventListener('pointerup', up);
        bar.removeEventListener('pointercancel', up);
        try {
          localStorage.setItem('castboard.sidebarWidth',
            String(parseFloat(getComputedStyle(document.body).getPropertyValue('--sidebar-width')) || 240));
        } catch (err) {}
      }
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', up);
      bar.addEventListener('pointercancel', up);
    });
    bar.addEventListener('dblclick', function () {
      document.body.style.removeProperty('--sidebar-width');
      try { localStorage.removeItem('castboard.sidebarWidth'); } catch (e) {}
    });
    return bar;
  }

  function structuralSig() {
    var devs = store.devices().map(function (d) { return d.uid + ':' + d.name + ':' + online(d) + ':' + d.role; }).sort().join('|');
    var hws = store.hardware().map(function (h) { return h.id + ':' + h.deviceUid + ':' + h.kind + ':' + h.name; }).sort().join('|');
    return devs + '#' + hws;
  }
  function refresh() {
    var sig = structuralSig();
    if (sig !== lastSig) { lastSig = sig; render(); }
    else updateSensorBadges();
  }

  /* ---------- 启动 ---------- */
  // 恢复上次拖动的侧栏宽度
  (function () {
    try {
      var w = parseFloat(localStorage.getItem('castboard.sidebarWidth'));
      if (w >= 180 && w <= 480) document.body.style.setProperty('--sidebar-width', w + 'px');
    } catch (e) {}
  })();

  window.CastboardDevices = { render: render, addHardware: openAddHardware };

  store.on('change', refresh);
  store.on('sync', refresh);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeCtx(); closeOverlay(); closePreview(); }
  });
  window.addEventListener('blur', function () { closeCtx(); closePreview(); });

  render();
})();
