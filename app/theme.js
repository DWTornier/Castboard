/* ============================================================
   Castboard · Material You (Material 3) 暗色 tonal 色板
   由一颗种子色生成，写进 :root 的 --md-* 变量。
   Layout 的 seed/accent 可调用 CastboardTheme.setSeed() 动态换色。
   ============================================================ */
(function () {
  'use strict';

  var DEFAULT_SEED = '#6750a4';

  function hexToHsl(hex) {
    var s = String(hex || '').trim().replace('#', '');
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    var r = parseInt(s.slice(0, 2), 16) / 255,
        g = parseInt(s.slice(2, 4), 16) / 255,
        b = parseInt(s.slice(4, 6), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    var h = 0, l = (max + min) / 2;
    var sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h: h, s: sat, l: l };
  }
  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(1, s)); l = Math.max(0, Math.min(1, l));
    var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    var r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    function t(v) { return ('0' + Math.round((v + m) * 255).toString(16)).slice(-2); }
    return '#' + t(r) + t(g) + t(b);
  }

  var tokens = {};
  function compute(seed) {
    var c = hexToHsl(seed) || hexToHsl(DEFAULT_SEED);
    var h = c.h, s = Math.max(.18, c.s);
    function tone(l) { return hslToHex(h, Math.min(.72, s * .85), l / 100); }
    function neutral(l) { return hslToHex(h, .08, l / 100); }
    function hue(off, l) { return hslToHex(h + off, Math.min(.5, s * .5), l / 100); }
    return {
      '--md-primary': tone(80),
      '--md-on-primary': tone(20),
      '--md-primary-container': tone(30),
      '--md-on-primary-container': tone(90),
      '--md-secondary-container': hue(30, 30),
      '--md-on-secondary-container': hue(30, 90),
      '--md-tertiary-container': hue(-30, 30),
      '--md-on-tertiary-container': hue(-30, 90),
      '--md-surface': neutral(6),
      '--md-surface-container-low': neutral(10),
      '--md-surface-container': neutral(12),
      '--md-surface-container-high': neutral(17),
      '--md-surface-container-highest': neutral(22),
      '--md-on-surface': neutral(90),
      '--md-on-surface-variant': neutral(75),
      '--md-outline': neutral(50),
      '--md-outline-variant': neutral(30),
      '--md-error': '#ffb4ab',
      '--md-on-error': '#690005',
      '--md-shape-small': '8px',
      '--md-shape-medium': '16px',
      '--md-shape-large': '28px',
      '--md-state-hover': 'rgba(255,255,255,.08)',
      '--md-state-pressed': 'rgba(255,255,255,.12)'
    };
  }

  function setSeed(seed) {
    tokens = compute(seed);
    Object.keys(tokens).forEach(function (k) {
      document.documentElement.style.setProperty(k, tokens[k]);
    });
    return tokens;
  }

  // 把 seed 色板写到任意元素（编辑器模拟层用），不污染全局
  function applyTo(el, seed) {
    var t = compute(seed);
    Object.keys(t).forEach(function (k) {
      if (el && el.style) el.style.setProperty(k, t[k]);
    });
    return t;
  }

  window.CastboardTheme = {
    defaultSeed: DEFAULT_SEED,
    setSeed: setSeed,
    compute: compute,
    applyTo: applyTo,
    tokens: function () { return tokens; }
  };
  setSeed(DEFAULT_SEED);
})();
