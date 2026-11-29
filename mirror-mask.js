/* ============================================================
   镜像避让遮罩（Reflection-Aware Mask）

   世界坐标系（单位 mm）：
     原点 = 地面上、显示屏可视区中心正下方、位于“等效反射面”上
     x    = 观察者面对镜子时的右方（= 屏幕向右）
     y    = 离地高度（向上）
     z    = 垂直镜面、指向房间（观察者 z > 0；显示屏像素层 z = -g；相机 z = -depth）

   核心公式（推导见《选型报告》§13）：
     身体上一点 P 在观察者眼中的镜像，落在屏幕上的位置
         S = E + k·(P − E)，   k = (z_E + g) / (z_E + z_P)
     P = E（眼睛自己）时 S = E：自己眼睛的镜像永远在眼睛正前方，与 g、距离无关。
   ============================================================ */
(() => {
  'use strict';
  const RAD = Math.PI / 180;
  const $ = id => document.getElementById(id);
  const stage = $('stage');
  const layer = $('maskLayer');
  const panel = $('calib');
  if (!stage || !layer || !panel) return;

  const STORE = 'mirror.calib.v1';
  const ACCENT = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff5a1f';

  const DEFAULTS = {
    display: { cx: 0, cy: 1550, w: 296.46, h: 527.04, rx: 1080, ry: 1920 },
    optics:  { coating: 'front', glassT: 4, glassN: 1.52, air: 2, coverT: 1.5, coverN: 1.5 },
    camera:  { x: 0, y: 1845, depth: 3, hfov: 70, w: 640, h: 480, pitch: 14, yaw: 0, roll: 0, mirrored: false,
               depthSrc: 'ipd', ipd: 63, fixedZ: 600 },
    body:    { headW: 160, headH: 235, headUp: 20, headDepth: 60, neckW: 112, shoulderDrop: 235,
               shoulderW: 460, shoulderR: 95, bodyDepth: 90, torsoLen: 1100 },
    mask:    { margin: 60, feather: 180, strength: 1, maxStrength: 0.12, binocular: true,
               fadeIn: 220, fadeOut: 650, hold: 1500, tau: 80, minCutoff: 1.0, beta: 0.004 },
    sim:     { on: true, follow: false, x: 0, y: 1600, z: 600, ipd: 63, headYaw: 0, fps: 15, noise: 0.6 },
    input:   { ws: false, url: 'ws://127.0.0.1:8766' }
  };

  /* ---------------- 配置读写 ---------------- */
  const clone = o => JSON.parse(JSON.stringify(o));
  function merge(base, over) {
    for (const k in over) {
      if (!(k in base)) continue;
      if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k])) merge(base[k], over[k]);
      else base[k] = over[k];
    }
    return base;
  }
  let C = clone(DEFAULTS);
  try { const s = localStorage.getItem(STORE); if (s) merge(C, JSON.parse(s)); } catch (e) {}
  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { try { localStorage.setItem(STORE, JSON.stringify(C)); } catch (e) {} }, 300);
  }
  const getP = p => p.split('.').reduce((o, k) => o[k], C);
  function setP(p, v) { const ks = p.split('.'), last = ks.pop(); ks.reduce((o, k) => o[k], C)[last] = v; }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ---------------- 向量 ---------------- */
  const V = (x, y, z) => ({ x, y, z });
  const add = (a, b) => V(a.x + b.x, a.y + b.y, a.z + b.z);
  const sub = (a, b) => V(a.x - b.x, a.y - b.y, a.z - b.z);
  const mul = (a, s) => V(a.x * s, a.y * s, a.z * s);
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  const cross = (a, b) => V(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  const len = a => Math.hypot(a.x, a.y, a.z);
  const norm = a => mul(a, 1 / (len(a) || 1));
  function rot(v, a, ang) {
    const c = Math.cos(ang), s = Math.sin(ang), d = dot(a, v), k = cross(a, v);
    return V(v.x * c + k.x * s + a.x * d * (1 - c),
             v.y * c + k.y * s + a.y * d * (1 - c),
             v.z * c + k.z * s + a.z * d * (1 - c));
  }

  /* ---------------- 由参数推导的几何量 ---------------- */
  const geo = { rev: 0 };
  function derive() {
    const o = C.optics, cm = C.camera, d = C.display;
    // 显示像素层相对等效反射面的“光学深度”（近轴近似：介质中厚度 t 的视深 = t / n）
    geo.g = (o.coating === 'front' ? o.glassT / o.glassN : 0) + o.air + o.coverT / o.coverN;
    geo.pitchX = d.w / d.rx;
    geo.pitchY = d.h / d.ry;
    // 针孔相机内参（方形像素，主点在画面中心）
    geo.fx = (cm.w / 2) / Math.tan(cm.hfov * RAD / 2);
    geo.fy = geo.fx;
    geo.cx = cm.w / 2;
    geo.cy = cm.h / 2;
    geo.vfov = 2 * Math.atan((cm.h / 2) / geo.fy) / RAD;
    // 相机外参：基准朝向 = 正对房间（F=+z，U=+y，R=F×U=−x），依次施加 偏航 → 俯仰 → 横滚
    const Y = V(0, 1, 0);
    let F = rot(V(0, 0, 1), Y, cm.yaw * RAD), U = rot(V(0, 1, 0), Y, cm.yaw * RAD);
    let R = cross(F, U);
    F = norm(rot(F, R, -cm.pitch * RAD));
    U = norm(rot(U, R, -cm.pitch * RAD));
    U = norm(rot(U, F, cm.roll * RAD));
    R = norm(cross(F, U));
    geo.F = F; geo.U = U; geo.R = R;
    geo.C = V(cm.x, cm.y, -cm.depth);
    geo.rev++;
  }
  derive();

  /* 世界点 → 相机像素 */
  function camProject(P) {
    const v = sub(P, geo.C), zc = dot(v, geo.F);
    if (zc < 1) return null;
    let u = geo.cx + geo.fx * dot(v, geo.R) / zc;
    const w = geo.cy - geo.fy * dot(v, geo.U) / zc;
    if (C.camera.mirrored) u = C.camera.w - u;
    return { u, v: w };
  }
  const inFrame = p => !!p && p.u >= 0 && p.u <= C.camera.w && p.v >= 0 && p.v <= C.camera.h;

  /* 双眼像素 → 视线方向（相机深度分量 = 1） + 像素瞳距 */
  let radarZ = null;
  function rayOf(u, v) {
    const cm = C.camera;
    if (cm.mirrored) u = cm.w - u;
    return add(add(mul(geo.R, (u - geo.cx) / geo.fx), mul(geo.U, -(v - geo.cy) / geo.fy)), geo.F);
  }
  function pixelRay(L, R) {
    const cm = C.camera;
    const uL = cm.mirrored ? cm.w - L[0] : L[0], uR = cm.mirrored ? cm.w - R[0] : R[0];
    const ipdPx = Math.hypot(uL - uR, L[1] - R[1]);
    return { dir: rayOf((L[0] + R[0]) / 2, (L[1] + R[1]) / 2), ipdPx, dL: rayOf(L[0], L[1]), dR: rayOf(R[0], R[1]) };
  }
  /* 已知双眼基线向量 b，解 z_R·d_R − z_L·d_L = b 的最小二乘（2 个未知数，3 个方程） */
  function solveBaseline(dL, dR, b) {
    const a11 = dot(dL, dL), a12 = -dot(dL, dR), a22 = dot(dR, dR);
    const r1 = -dot(dL, b), r2 = dot(dR, b);
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-12) return null;
    return { zL: (r1 * a22 - a12 * r2) / det, zR: (a11 * r2 - a12 * r1) / det };
  }
  /* 双眼像素 → 眼睛（双眼中点）世界坐标 */
  function eyeFromPixels(L, R, headYaw) {
    const cm = C.camera, pr = pixelRay(L, R);
    if (cm.depthSrc === 'ipd') {
      const yaw = headYaw || 0;
      const b = V(Math.cos(yaw) * cm.ipd, 0, Math.sin(yaw) * cm.ipd);
      let s = solveBaseline(pr.dL, pr.dR, b);
      if (!s || s.zL <= 0 || s.zR <= 0) s = solveBaseline(pr.dL, pr.dR, mul(b, -1));
      if (s && s.zL > 0 && s.zR > 0) {
        const E = mul(add(add(geo.C, mul(pr.dL, s.zL)), add(geo.C, mul(pr.dR, s.zR))), 0.5);
        return { E, ipdPx: pr.ipdPx, zc: (s.zL + s.zR) / 2 };
      }
      const zc = geo.fx * cm.ipd * Math.cos(yaw) / Math.max(1e-3, pr.ipdPx);
      return { E: add(geo.C, mul(pr.dir, zc)), ipdPx: pr.ipdPx, zc };
    }
    const Z = radarZ != null ? radarZ : cm.fixedZ;
    const zc = Math.abs(pr.dir.z) < 1e-6 ? 0 : (Z - geo.C.z) / pr.dir.z;
    return { E: add(geo.C, mul(pr.dir, zc)), ipdPx: pr.ipdPx, zc };
  }

  /* 显示平面上的世界坐标（mm）⇄ 舞台像素 */
  const toStage = (X, Y) => ({
    x: (X - (C.display.cx - C.display.w / 2)) / geo.pitchX,
    y: ((C.display.cy + C.display.h / 2) - Y) / geo.pitchY
  });
  const fromStage = (x, y) => ({
    X: C.display.cx - C.display.w / 2 + x * geo.pitchX,
    Y: C.display.cy + C.display.h / 2 - y * geo.pitchY
  });

  /* 镜像缩放：位于眼睛后方 dz 的身体点，其镜像在屏幕上的比例 */
  const kOf = (ez, dz) => (ez + geo.g) / (2 * ez + dz);

  /* 人体轮廓在屏幕上的形状（单位：屏幕 mm，原点 = 眼睛锚点，y 向下） */
  function shapeParts(ez) {
    const b = C.body, m = C.mask;
    const kh = kOf(ez, b.headDepth), kb = kOf(ez, b.bodyDepth), k0 = kOf(ez, 0);
    const bino = m.binocular ? C.camera.ipd * (1 - k0) / 2 : 0;
    const head = { cx: 0, cy: -b.headUp * kh, rx: b.headW / 2 * kh, ry: b.headH / 2 * kh };
    const neckTop = head.cy + head.ry * 0.6;
    const torso = { x: -b.shoulderW / 2 * kb, y: b.shoulderDrop * kb, w: b.shoulderW * kb, h: b.torsoLen * kb, r: b.shoulderR * kb };
    return {
      kh, kb, k0, bino, head, torso,
      neck: { x: -b.neckW / 2 * kb, y: neckTop, w: b.neckW * kb, h: torso.y - neckTop + 1 },
      e: m.margin * k0,
      sigma: Math.max(0.01, m.feather * k0 / 2.5)
    };
  }

  function pathShape(ctx, P, e, sx) {
    const h = P.head, n = P.neck, t = P.torso;
    ctx.moveTo(sx + h.cx + h.rx + e, h.cy);
    ctx.ellipse(sx + h.cx, h.cy, h.rx + e, h.ry + e, 0, 0, Math.PI * 2);
    ctx.rect(sx + n.x - e, n.y, n.w + 2 * e, n.h);
    const x = sx + t.x - e, y = t.y - e, w = t.w + 2 * e, hh = t.h + e, r = Math.min(t.r + e, w / 2, hh);
    ctx.moveTo(x, y + hh);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + hh);
    ctx.closePath();
  }

  /* 轮廓（虚线）由 pathShape 画到 canvas，配合 setLineDash */
  function strokeShape(ctx, P, e, sx) {
    pathShape(ctx, P, e, sx);
    ctx.stroke();
  }

  /* ---------------- 预渲染遮罩与轮廓（只在参数或距离明显变化时重建） ---------------- */
  const MM = 2; // 遮罩画布：每像素 = 2 屏幕 mm（羽化很宽，放大后看不出低分辨率）
  let canFilter = null;

  function buildMask(tr, ez) {
    const P = shapeParts(ez), e = P.e, s3 = P.sigma * 3;
    const halfW = Math.max(P.head.rx, P.torso.w / 2) + e + P.bino + s3;
    const top = -(P.head.cy - P.head.ry) + e + s3;
    const bot = P.torso.y + P.torso.h + e + s3;
    const W = Math.ceil(halfW * 2 / MM), H = Math.ceil((top + bot) / MM);
    const ax = halfW / MM, ay = top / MM;

    const tmp = document.createElement('canvas');
    tmp.width = W; tmp.height = H;
    const t = tmp.getContext('2d');
    t.setTransform(1 / MM, 0, 0, 1 / MM, ax, ay);
    t.fillStyle = '#000';
    t.beginPath();
    for (const sx of P.bino > 0 ? [-P.bino, P.bino] : [0]) pathShape(t, P, e, sx);
    t.fill('nonzero');

    const cv = tr.cv;
    cv.width = W; cv.height = H;
    const c = cv.getContext('2d');
    if (canFilter === null) canFilter = typeof c.filter === 'string';
    c.clearRect(0, 0, W, H);
    if (canFilter) {
      c.filter = `blur(${(P.sigma / MM).toFixed(2)}px)`;
      c.drawImage(tmp, 0, 0);
      c.filter = 'none';
    } else {
      c.drawImage(tmp, 0, 0);
    }

    /* 调试轮廓：独立 canvas，与舞台 1:1 像素（1 canvas px = 1 CSS px），线宽/字号直接用 CSS px */
    const pwx = geo.pitchX, pwy = geo.pitchY;
    const oW = Math.ceil(halfW * 2 / pwx), oH = Math.ceil((top + bot) / pwy);
    const oax = halfW / pwx, oay = top / pwy;
    const ov = tr.ov;
    ov.width = oW; ov.height = oH;
    const o = ov.getContext('2d');
    o.clearRect(0, 0, oW, oH);
    o.setTransform(1 / pwx, 0, 0, 1 / pwy, oax, oay);
    o.lineCap = 'butt'; o.lineJoin = 'miter';
    o.font = '700 11px "Helvetica Neue", Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif';

    // 白色虚线：身体轮廓（含双眼视差两侧）
    o.strokeStyle = '#fff';
    o.lineWidth = 1.5;
    o.setLineDash([6, 5]);
    for (const sx of P.bino > 0 ? [-P.bino, P.bino] : [0]) strokeShape(o, P, 0, sx);

    if (P.bino > 0) {
      o.strokeStyle = 'rgba(255,255,255,.35)';
      o.lineWidth = 1;
      o.setLineDash([]);
      strokeShape(o, P, 0, -P.bino);
      strokeShape(o, P, 0, P.bino);
    }

    // 橙色虚线：外扩 margin 边界
    o.strokeStyle = ACCENT;
    o.lineWidth = 1;
    o.setLineDash([3, 4]);
    for (const sx of P.bino > 0 ? [-P.bino, P.bino] : [0]) strokeShape(o, P, e, sx);

    // 橙色十字（眼睛锚点）
    o.setLineDash([]);
    o.lineWidth = 1.5;
    o.beginPath();
    o.moveTo(-9, 0); o.lineTo(9, 0);
    o.moveTo(0, -9); o.lineTo(0, 9);
    o.stroke();

    // 白色小圆（眼位参考）
    o.strokeStyle = '#fff';
    o.lineWidth = 1;
    o.beginPath(); o.arc(0, 0, 4, 0, Math.PI * 2); o.stroke();

    // 标签
    const tx = P.head.rx + e + P.bino + 6, ty = -P.head.ry * 0.3;
    o.fillStyle = '#fff';
    o.textBaseline = 'alphabetic';
    o.fillText(`EYE · k ${P.k0.toFixed(3)}`, tx, ty);
    o.fillStyle = 'rgba(255,255,255,.6)';
    o.fillText(`Z ${Math.round(ez)} MM · BINO ±${P.bino.toFixed(1)} MM`, tx, ty + 15);

    tr.built = { ez, rev: geo.rev, ax, ay, oax, oay };
  }

  /* ---------------- One Euro 滤波 ---------------- */
  class OneEuro {
    constructor() { this.reset(); }
    reset() { this.x = null; this.dx = 0; this.t = 0; }
    filter(x, t, minCut, beta) {
      if (this.x === null) { this.x = x; this.t = t; return x; }
      const dt = Math.max(1e-3, (t - this.t) / 1000);
      this.t = t;
      const a = fc => 1 / (1 + 1 / (2 * Math.PI * fc * dt));
      this.dx += a(1.0) * ((x - this.x) / dt - this.dx);
      const fc = minCut + beta * Math.abs(this.dx);
      this.x += a(fc) * (x - this.x);
      return this.x;
    }
  }

  /* ---------------- 多人跟踪（最多 3 人） ---------------- */
  const tracks = [];
  let showOutline = false;
  function makeTrack() {
    const cv = document.createElement('canvas');
    cv.className = 'mk';
    const ov = document.createElement('canvas');
    ov.className = 'ov';
    layer.appendChild(cv);
    layer.appendChild(ov);
    const tr = { cv, ov, f: [new OneEuro(), new OneEuro(), new OneEuro()], tgt: null, pos: null,
                 alpha: 0, str: C.mask.strength, seen: -1e9, built: null, vis: false, ovVis: false, src: '' };
    tracks.push(tr);
    return tr;
  }

  function ingest(Es, now, src) {
    const used = new Set(), m = C.mask;
    for (const E of Es) {
      if (!isFinite(E.x) || !isFinite(E.y) || !isFinite(E.z) || E.z <= 50) continue;
      let best = null, bd = 350;
      for (const tr of tracks) {
        if (used.has(tr) || !tr.tgt || now - tr.seen > 2000) continue;
        const d = len(sub(tr.tgt, E));
        if (d < bd) { bd = d; best = tr; }
      }
      if (!best) {
        best = tracks.find(t => !used.has(t) && now - t.seen > m.hold + m.fadeOut * 4) || (tracks.length < 3 ? makeTrack() : null);
        if (!best) continue;
        best.f.forEach(f => f.reset());
        best.pos = null;
      }
      used.add(best);
      best.tgt = V(best.f[0].filter(E.x, now, m.minCutoff, m.beta),
                   best.f[1].filter(E.y, now, m.minCutoff, m.beta),
                   best.f[2].filter(E.z, now, m.minCutoff, m.beta));
      best.seen = now;
      best.src = src;
    }
  }

  /* ---------------- 模拟观察者：真值 → 相机像素（加噪声）→ 反算 ---------------- */
  const status = { src: '—', state: 'idle', last: null };
  let simNext = 0;
  function gauss() {
    let u = 0, v = 0;
    while (!u) u = Math.random();
    while (!v) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function simStep(now) {
    if (now < simNext) return;
    simNext = now + 1000 / Math.max(1, C.sim.fps);
    const s = C.sim, yaw = s.headYaw * RAD;
    const E = V(s.x, s.y, s.z);
    const half = V(Math.cos(yaw) * s.ipd / 2, 0, Math.sin(yaw) * s.ipd / 2);
    const pL = camProject(sub(E, half)), pR = camProject(add(E, half));
    const rec = { truth: E, pL, pR, ok: inFrame(pL) && inFrame(pR), src: 'SIM' };
    if (rec.ok) {
      rec.L = [pL.u + gauss() * s.noise, pL.v + gauss() * s.noise];
      rec.R = [pR.u + gauss() * s.noise, pR.v + gauss() * s.noise];
      rec.est = eyeFromPixels(rec.L, rec.R, 0);
      ingest([rec.est.E], now, 'SIM');
    }
    status.last = rec;
    status.src = 'SIM';
    status.state = rec.ok ? 'track' : 'fov';
  }

  /* ---------------- WebSocket 输入（真实检测器） ----------------
     {"faces":[{"l":[u,v],"r":[u,v],"yaw":0.0}]}   相机像素坐标（推荐，标定参数全部在前端生效）
     {"faces":[{"eye":[x,y,z]}]}                   或直接给世界坐标（mm）
     {"radar":{"z":650}}                           可选：雷达测得的距离，配合“固定距离 / 雷达”模式
  */
  let ws = null, wsLastMsg = -1e9, wsRetry = 0;
  const wsFresh = now => now - wsLastMsg < 1500;
  function wsTick(now) {
    if (!C.input.ws) { if (ws) { try { ws.close(); } catch (e) {} ws = null; } return; }
    if (ws || now < wsRetry) return;
    wsRetry = now + 4000;
    try {
      ws = new WebSocket(C.input.url);
      ws.onmessage = ev => { try { handleMsg(JSON.parse(ev.data)); } catch (e) {} };
      ws.onclose = () => { ws = null; };
      ws.onerror = () => {};
    } catch (e) { ws = null; }
  }
  function handleMsg(msg) {
    const now = performance.now();
    if (msg.radar && typeof msg.radar.z === 'number') radarZ = msg.radar.z;
    if (!Array.isArray(msg.faces)) return;
    wsLastMsg = now;
    const Es = [];
    let rec = null;
    for (const f of msg.faces) {
      if (Array.isArray(f.eye)) Es.push(V(f.eye[0], f.eye[1], f.eye[2]));
      else if (Array.isArray(f.l) && Array.isArray(f.r)) {
        const est = eyeFromPixels(f.l, f.r, f.yaw || 0);
        Es.push(est.E);
        if (!rec) rec = { L: f.l, R: f.r, est, ok: true, src: 'WS' };
      }
    }
    ingest(Es, now, 'WS');
    status.src = 'WS';
    status.state = Es.length ? 'track' : 'none';
    if (rec) status.last = rec;
  }

  /* ---------------- 每帧（由主循环调用，只改 transform / opacity） ---------------- */
  function tick(now, dt) {
    wsTick(now);
    if (C.sim.on && !wsFresh(now)) simStep(now);
    const m = C.mask;
    const goalStr = window.__mirror && window.__mirror.isMax() ? m.maxStrength : m.strength;
    const kf = 1 - Math.exp(-dt / Math.max(1, m.tau));
    for (const tr of tracks) {
      const seen = now - tr.seen < m.hold;
      tr.alpha += ((seen ? 1 : 0) - tr.alpha) * (1 - Math.exp(-dt / Math.max(1, seen ? m.fadeIn : m.fadeOut)));
      tr.str += (goalStr - tr.str) * (1 - Math.exp(-dt / 350));
      if (!tr.tgt) continue;
      tr.pos = tr.pos ? add(tr.pos, mul(sub(tr.tgt, tr.pos), kf)) : { ...tr.tgt };
      const op = tr.alpha * tr.str;
      const visible = op > 0.003;
      if (visible !== tr.vis) { tr.cv.style.visibility = visible ? 'visible' : 'hidden'; tr.vis = visible; }
      const ovOn = showOutline && tr.alpha > 0.02;
      if (ovOn !== tr.ovVis) { tr.ov.style.visibility = ovOn ? 'visible' : 'hidden'; tr.ovVis = ovOn; }
      if (!visible && !ovOn) continue;
      const ez = Math.max(150, tr.pos.z);
      if (!tr.built || tr.built.rev !== geo.rev || Math.abs(ez - tr.built.ez) / tr.built.ez > 0.04) buildMask(tr, ez);
      const s = toStage(tr.pos.x, tr.pos.y);
      if (visible) {
        const scx = MM / geo.pitchX, scy = MM / geo.pitchY;
        tr.cv.style.transform = `translate3d(${(s.x - tr.built.ax * scx).toFixed(2)}px,${(s.y - tr.built.ay * scy).toFixed(2)}px,0) scale(${scx.toFixed(4)},${scy.toFixed(4)})`;
        tr.cv.style.opacity = op.toFixed(3);
      }
      if (ovOn) {
        tr.ov.style.transform = `translate3d(${(s.x - tr.built.oax).toFixed(2)}px,${(s.y - tr.built.oay).toFixed(2)}px,0)`;
        tr.ov.style.opacity = Math.min(1, tr.alpha * 1.2).toFixed(3);
      }
    }
    if (panelOpen) panelTick(now);
  }

  /* ---------------- 校准面板 ---------------- */
  const SCHEMA = [
    ['显示屏（竖装，可视区）', true, [
      ['display.cy', '可视区中心离地高度', 'mm', 800, 2100, 1],
      ['display.cx', '可视区中心水平偏移', 'mm', -400, 400, 1, '世界坐标 x 的参考点，一般保持 0'],
      ['display.w', '可视区宽（竖装后）', 'mm', 150, 500, 0.01],
      ['display.h', '可视区高（竖装后）', 'mm', 300, 900, 0.01]
    ]],
    ['镜面与间隙', false, [
      ['optics.coating', '半反膜所在面', 'sel', [['front', '玻璃朝人的一面'], ['back', '玻璃朝屏的一面']]],
      ['optics.glassT', '玻璃厚度', 'mm', 0, 12, 0.1],
      ['optics.glassN', '玻璃折射率', '', 1.3, 1.9, 0.01],
      ['optics.air', '玻璃背面到面板表面的空气间隙', 'mm', 0, 80, 0.5],
      ['optics.coverT', '面板表面到像素层', 'mm', 0, 5, 0.1],
      ['optics.coverN', '面板表层折射率', '', 1.3, 1.9, 0.01]
    ]],
    ['摄像头（外参 + 内参）', true, [
      ['camera.x', '水平位置', 'mm', -400, 400, 1],
      ['camera.y', '离地高度', 'mm', 800, 2300, 1],
      ['camera.depth', '镜头在反射面后方', 'mm', 0, 80, 0.5],
      ['camera.hfov', '水平视场角 HFOV', '°', 30, 140, 0.5],
      ['camera.w', '画面宽', 'px', 160, 1920, 1],
      ['camera.h', '画面高', 'px', 120, 1080, 1],
      ['camera.pitch', '俯仰（向下为正）', '°', -30, 60, 0.5],
      ['camera.yaw', '偏航（转向观察者右侧为正）', '°', -45, 45, 0.5],
      ['camera.roll', '横滚', '°', -30, 30, 0.5],
      ['camera.mirrored', '画面已被驱动水平镜像', 'chk'],
      ['camera.depthSrc', '距离来源', 'sel', [['ipd', '瞳距估算（单目）'], ['fixed', '固定距离 / 毫米波雷达']]],
      ['camera.ipd', '瞳距 IPD（标定值）', 'mm', 50, 75, 0.1],
      ['camera.fixedZ', '固定距离 / 标定用实测距离', 'mm', 200, 2000, 1]
    ]],
    ['人体轮廓模型（真实尺寸）', false, [
      ['body.headW', '头宽', 'mm', 100, 240, 1],
      ['body.headH', '头高（头顶到下巴）', 'mm', 150, 320, 1],
      ['body.headUp', '头部中心高于眼睛', 'mm', -40, 80, 1],
      ['body.headDepth', '头部轮廓在眼睛后方', 'mm', 0, 150, 1],
      ['body.neckW', '颈宽', 'mm', 60, 200, 1],
      ['body.shoulderDrop', '肩线低于眼睛', 'mm', 120, 400, 1],
      ['body.shoulderW', '肩宽', 'mm', 300, 650, 1],
      ['body.shoulderR', '肩部圆角', 'mm', 0, 200, 1],
      ['body.bodyDepth', '肩 / 躯干在眼睛后方', 'mm', 0, 250, 1],
      ['body.torsoLen', '躯干向下延伸', 'mm', 200, 1600, 1]
    ]],
    ['遮罩', true, [
      ['mask.margin', '外扩（真实尺寸）', 'mm', 0, 250, 1, '50% 灰度边界离身体轮廓的距离'],
      ['mask.feather', '羽化宽度（真实尺寸）', 'mm', 0, 500, 1],
      ['mask.strength', '强度', '', 0, 1, 0.01, '1 = 核心区完全不显示界面'],
      ['mask.maxStrength', '地图最大化时强度', '', 0, 1, 0.01, '用户主动最大化控件时，允许界面盖住自己'],
      ['mask.binocular', '双眼视差补偿', 'chk'],
      ['mask.fadeIn', '出现淡入', 'ms', 0, 2000, 10],
      ['mask.fadeOut', '消失淡出', 'ms', 0, 4000, 10],
      ['mask.hold', '丢失后保持', 'ms', 0, 6000, 50],
      ['mask.tau', '跟随平滑 τ', 'ms', 0, 600, 5],
      ['mask.minCutoff', 'One Euro 最小截止频率', 'Hz', 0.05, 5, 0.05],
      ['mask.beta', 'One Euro β（速度系数）', '', 0, 0.05, 0.0005]
    ]],
    ['模拟观察者 / 输入', true, [
      ['sim.on', '启用模拟观察者', 'chk'],
      ['sim.follow', '鼠标跟随（滚轮调距离）  [F]', 'chk'],
      ['sim.x', '眼睛水平位置', 'mm', -600, 600, 1],
      ['sim.y', '眼睛离地高度', 'mm', 900, 2100, 1],
      ['sim.z', '眼睛离镜面距离', 'mm', 150, 2000, 1],
      ['sim.ipd', '真实瞳距', 'mm', 50, 75, 0.1],
      ['sim.headYaw', '头部偏转（检测器未知）', '°', -60, 60, 1],
      ['sim.fps', '检测帧率', 'Hz', 1, 60, 1],
      ['sim.noise', '关键点噪声 σ', 'px', 0, 5, 0.1],
      ['input.ws', '接收 WebSocket 检测结果', 'chk', null, null, null, `地址见导出 JSON 的 input.url（默认 ${DEFAULTS.input.url}）`]
    ]]
  ];

  let panelOpen = false, panelBuilt = false, panelAcc = 0;
  const ctrls = {};
  const decimals = st => (String(st).split('.')[1] || '').length;

  function buildPanel() {
    let h = `<div class="ch"><b>镜像避让遮罩 · 参数与校准</b><button id="calX" title="关闭 [C]">×</button></div>
      <div class="rd" id="calRd"></div>
      <div class="camw"><canvas id="camView" width="640" height="480"></canvas><div class="cvl" id="camLbl"></div></div>`;
    for (const [title, open, items] of SCHEMA) {
      h += `<details${open ? ' open' : ''}><summary>${title}</summary>`;
      for (const it of items) {
        const [p, label, kind] = it;
        if (kind === 'sel') {
          h += `<div class="it"><label class="row"><span>${label}</span><select data-p="${p}">${it[3].map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label></div>`;
        } else if (kind === 'chk') {
          const hint = it[6];
          h += `<div class="it"><label class="row"><span>${label}</span><input type="checkbox" data-p="${p}"></label>${hint ? `<div class="hint">${hint}</div>` : ''}</div>`;
        } else {
          const [, , unit, mn, mx, st, hint] = it;
          h += `<div class="it"><label class="row"><span>${label}<em>${unit}</em></span><input type="number" data-p="${p}" min="${mn}" max="${mx}" step="${st}"></label>` +
               `<input type="range" data-p="${p}" min="${mn}" max="${mx}" step="${st}">${hint ? `<div class="hint">${hint}</div>` : ''}</div>`;
        }
      }
      h += `</details>`;
    }
    h += `<div class="btns">
        <button id="calIpd" class="wide">按“固定 / 标定用实测距离”反推瞳距 IPD</button>
        <button id="calCopy">导出 JSON</button><button id="calImp">导入 JSON</button>
        <button id="calReset" class="wide">恢复默认参数</button>
      </div><textarea id="calTxt" spellcheck="false"></textarea>`;
    panel.innerHTML = h;

    panel.querySelectorAll('[data-p]').forEach(el => {
      const p = el.dataset.p;
      (ctrls[p] = ctrls[p] || []).push(el);
      const evt = el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        let v;
        if (el.type === 'checkbox') v = el.checked;
        else if (el.tagName === 'SELECT') v = el.value;
        else { v = parseFloat(el.value); if (!isFinite(v)) return; }
        setP(p, v);
        derive();
        sync([p], el);
        save();
      });
    });
    $('calX').addEventListener('click', () => setPanel(false));
    $('calIpd').addEventListener('click', calibIpd);
    $('calCopy').addEventListener('click', () => {
      const txt = JSON.stringify(C, null, 2), ta = $('calTxt');
      ta.value = txt; ta.classList.add('on'); ta.select();
      if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
      flash('已导出（同时尝试复制到剪贴板）');
    });
    $('calImp').addEventListener('click', () => {
      const ta = $('calTxt');
      if (!ta.classList.contains('on') || !ta.value.trim()) {
        ta.value = ''; ta.classList.add('on'); ta.placeholder = '把 JSON 粘贴到这里，再点一次“导入 JSON”'; ta.focus(); return;
      }
      try { merge(C, JSON.parse(ta.value)); derive(); sync(); save(); ta.classList.remove('on'); flash('已导入'); }
      catch (e) { flash('解析失败：' + e.message); }
    });
    $('calReset').addEventListener('click', () => { C = clone(DEFAULTS); derive(); sync(); save(); flash('已恢复默认'); });
    panelBuilt = true;
    sync();
  }

  function sync(paths, except) {
    if (!panelBuilt) return;
    for (const p of paths || Object.keys(ctrls)) {
      const v = getP(p);
      for (const el of ctrls[p] || []) {
        if (el === except) continue;
        if (el.type === 'checkbox') el.checked = !!v;
        else if (el.tagName === 'SELECT') el.value = v;
        else el.value = typeof v === 'number' ? +v.toFixed(decimals(el.step)) : v;
      }
    }
  }

  /* 已知实测距离 Z（站在地面标记处）→ 两条视线分别与平面 z = Z 求交 → 两交点距离即瞳距 */
  function calibIpd() {
    const r = status.last;
    if (!r || !r.L) { flash('当前没有检测到眼睛，无法标定'); return; }
    const { dL, dR } = pixelRay(r.L, r.R);
    const Z = C.camera.fixedZ;
    const tL = (Z - geo.C.z) / dL.z, tR = (Z - geo.C.z) / dR.z;
    if (!(tL > 0 && tR > 0)) { flash('距离无效'); return; }
    const EL = add(geo.C, mul(dL, tL)), ER = add(geo.C, mul(dR, tR));
    C.camera.ipd = +len(sub(ER, EL)).toFixed(1);
    derive(); sync(['camera.ipd']); save();
    flash(`已标定：IPD = ${C.camera.ipd} mm`);
  }
  let flashMsg = '', flashUntil = 0;
  function flash(t) { flashMsg = t; flashUntil = performance.now() + 2500; }

  function setPanel(on) {
    panelOpen = on;
    if (on && !panelBuilt) buildPanel();
    panel.classList.toggle('on', on);
    const b = $('bCal');
    if (b) b.classList.toggle('on', on);
  }
  const bCal = $('bCal');
  if (bCal) bCal.addEventListener('click', () => setPanel(!panelOpen));

  const f0 = v => Math.round(v), f1 = v => v.toFixed(1);
  function panelTick(now) {
    panelAcc += 1;
    if (panelAcc % 8) return;
    const r = status.last;
    const tr = tracks.find(t => now - t.seen < C.mask.hold) || null;
    const ez = tr && tr.pos ? Math.max(150, tr.pos.z) : C.sim.z;
    const P = shapeParts(ez);
    const lines = [];
    lines.push(`有效间隙 g = <b>${f1(geo.g)} mm</b>    镜像缩放 k₀ = <b>${P.k0.toFixed(4)}</b>`);
    lines.push(`头部 k = ${P.kh.toFixed(3)} · 躯干 k = ${P.kb.toFixed(3)} · 双眼视差 ±<b>${f1(P.bino)} mm</b>（屏上）`);
    lines.push(`相机 fx = ${f1(geo.fx)} px · VFOV = ${f1(geo.vfov)}° · 屏幕像素间距 ${geo.pitchX.toFixed(4)} mm`);
    if (r) {
      if (r.truth) lines.push(`真值眼位    (${f0(r.truth.x)}, ${f0(r.truth.y)}, ${f0(r.truth.z)}) mm`);
      if (r.est) {
        const E = r.est.E;
        lines.push(`单帧估计    (${f0(E.x)}, ${f0(E.y)}, ${f0(E.z)}) mm · 像素瞳距 ${f1(r.est.ipdPx)} px`);
        if (r.truth) {
          const d = sub(E, r.truth);
          lines.push(`单帧误差    Δx ${f1(d.x)}  Δy ${f1(d.y)}  Δz ${f1(d.z)} mm`);
        }
      }
      if (tr && tr.pos) {
        const s = toStage(tr.pos.x, tr.pos.y);
        lines.push(`滤波后眼位  (${f0(tr.pos.x)}, ${f0(tr.pos.y)}, ${f0(tr.pos.z)}) → 屏幕 (<b>${f0(s.x)}, ${f0(s.y)}</b>) px`);
      }
    }
    const st = status.state === 'fov' ? '<span class="warn">眼睛超出相机视野</span>' :
               status.state === 'track' ? '跟踪中' : '无输入';
    const wsTxt = C.input.ws ? (ws && ws.readyState === 1 ? (wsFresh(now) ? 'WS 已连接' : 'WS 已连接·无数据') : 'WS 连接中…') : 'WS 关闭';
    lines.push(`状态：${st} · 来源 ${status.src} · ${wsTxt} · 遮罩 ${tracks.filter(t => t.vis).length} 个`);
    if (now < flashUntil) lines.push(`<span class="warn">${flashMsg}</span>`);
    $('calRd').innerHTML = lines.join('\n');
    drawCamView(r);
  }

  function drawCamView(r) {
    const cv = $('camView'), cm = C.camera;
    const W = 640, H = Math.round(640 * cm.h / cm.w);
    if (cv.height !== H) cv.height = H;
    const x = cv.getContext('2d'), s = W / cm.w;
    x.fillStyle = '#050505'; x.fillRect(0, 0, W, H);
    x.strokeStyle = 'rgba(255,255,255,.12)'; x.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      x.beginPath(); x.moveTo(W * i / 4, 0); x.lineTo(W * i / 4, H); x.stroke();
      x.beginPath(); x.moveTo(0, H * i / 4); x.lineTo(W, H * i / 4); x.stroke();
    }
    x.strokeStyle = 'rgba(255,255,255,.4)';
    x.beginPath();
    x.moveTo(W / 2 - 10, H / 2); x.lineTo(W / 2 + 10, H / 2);
    x.moveTo(W / 2, H / 2 - 10); x.lineTo(W / 2, H / 2 + 10);
    x.stroke();
    if (r && r.pL && r.pR) {
      x.strokeStyle = 'rgba(255,255,255,.75)'; x.lineWidth = 2;
      for (const p of [r.pL, r.pR]) { x.beginPath(); x.arc(p.u * s, p.v * s, 9, 0, Math.PI * 2); x.stroke(); }
    }
    if (r && r.L && r.R) {
      x.fillStyle = ACCENT;
      for (const p of [r.L, r.R]) { x.beginPath(); x.arc(p[0] * s, p[1] * s, 4.5, 0, Math.PI * 2); x.fill(); }
      x.strokeStyle = ACCENT; x.lineWidth = 1.5;
      x.beginPath(); x.moveTo(r.L[0] * s, r.L[1] * s); x.lineTo(r.R[0] * s, r.R[1] * s); x.stroke();
    }
    if (status.state === 'fov') {
      x.fillStyle = ACCENT;
      x.font = '700 20px Helvetica Neue, Helvetica, Arial, sans-serif';
      x.fillText('OUT OF CAMERA FOV', 16, 32);
    }
    $('camLbl').textContent = `相机画面 ${cm.w}×${cm.h}（白圈 = 真值投影，橙点 = 带噪声的检测结果）${cm.mirrored ? ' · 已镜像' : ''}`;
  }

  /* ---------------- 交互 ---------------- */
  window.addEventListener('pointermove', e => {
    if (!C.sim.follow || !C.sim.on) return;
    const r = stage.getBoundingClientRect();
    const x = (e.clientX - r.left) * (1080 / r.width), y = (e.clientY - r.top) * (1920 / r.height);
    if (x < 0 || x > 1080 || y < 0 || y > 1920) return;
    const p = fromStage(x, y);
    C.sim.x = Math.round(p.X);
    C.sim.y = Math.round(p.Y);
    sync(['sim.x', 'sim.y']);
    save();
  });
  stage.addEventListener('wheel', e => {
    if (!C.sim.follow || !C.sim.on) return;
    e.preventDefault();
    C.sim.z = clamp(C.sim.z + Math.sign(e.deltaY) * 25, 150, 2000);
    sync(['sim.z']);
    save();
  }, { passive: false });
  document.addEventListener('keydown', e => {
    const tg = e.target && e.target.tagName;
    if (tg === 'INPUT' || tg === 'SELECT' || tg === 'TEXTAREA') return;
    if (e.key === 'c' || e.key === 'C') setPanel(!panelOpen);
    else if (e.key === 'f' || e.key === 'F') { C.sim.follow = !C.sim.follow; sync(['sim.follow']); save(); }
  });

  window.__mirrorMask = {
    tick,
    setOutline(on) { showOutline = !!on; },
    config: () => C,
    geometry: () => geo,
    eyeFromPixels,
    camProject
  };

  const q = new URLSearchParams(location.search);
  if (q.has('calib')) setPanel(true);
  if (q.has('follow')) C.sim.follow = true;
  for (const [k, p] of [['sx', 'x'], ['sy', 'y'], ['sz', 'z'], ['syaw', 'headYaw']]) {
    if (q.has(k) && isFinite(+q.get(k))) C.sim[p] = +q.get(k);
  }
})();
