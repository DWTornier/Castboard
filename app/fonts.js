/* ============================================================
   Castboard · 内置字体库
   manifest.json 是唯一真源：字体文件、家族、变体（字重 / 斜体）、
   unicode-range 都在这里声明。运行时按它注入 @font-face。

   同步策略（两层）：
   1) 字体二进制随软件分发在 app/fonts/，构建脚本把整个 app/ 同步进
      client/web/。主界面窗口、镜子窗口、LAN 上每台装了同版 Castboard
      的机器，本地都有同一套文件 —— 不依赖任何系统字体。
   2) 只有「目录」进事件流（fonts.manifest.set，约 14KB）。新增字体时
      把 woff2 放进 app/fonts/ 并 bump manifest.version，目录会自动
      gossip 到各端；各端用同一 ID 解析同一字形，不会传 11MB 二进制。
   ============================================================ */
(function () {
  'use strict';

  var data = { version: 0, ranges: {}, families: [] };
  var byId = {};
  var ready = null, appliedVersion = -1;
  // 注入的是文档级 <style> / fetch 从页面发起，路径都相对 index.html
  var BASE = './app/fonts/';

  function i18nLang() {
    return window.CastboardI18n && window.CastboardI18n.get() === 'en' ? 'en' : 'zh';
  }
  function label(v) { return v[i18nLang()] || v.en || v.zh || v.id; }

  function inject() {
    var css = [];
    data.families.forEach(function (f) {
      f.faces.forEach(function (fc) {
        css.push('@font-face{' +
          'font-family:"' + f.css + '";' +
          'font-style:' + fc.style + ';' +
          'font-weight:' + fc.weight + ';' +
          'font-display:swap;' +
          'src:url("' + BASE + fc.file + '") format("woff2");' +
          'unicode-range:' + (data.ranges[fc.range] || '') + ';' +
          '}');
      });
    });
    var style = document.getElementById('cb-font-faces');
    if (!style) {
      style = document.createElement('style');
      style.id = 'cb-font-faces';
      document.head.appendChild(style);
    }
    style.textContent = css.join('\n');
  }

  function index() {
    byId = {};
    data.families.forEach(function (f) { byId[f.id] = f; });
  }

  function adopt(candidate, fromPeer) {
    if (!candidate || !Array.isArray(candidate.families)) return false;
    var v = Number(candidate.version) || 0;
    if (v <= Number(data.version || 0)) return false;
    data = candidate;
    index();
    inject();
    appliedVersion = v;
    if (!fromPeer && window.CastboardStore) {
      // 本机软件版本更新，把新目录广播给 LAN
      window.CastboardStore.publish('fonts.manifest.set', { manifest: data });
    }
    try { window.dispatchEvent(new CustomEvent('castboard:fonts', { detail: { version: v } })); } catch (e) {}
    return true;
  }

  function peerManifest() {
    var s = window.CastboardStore && window.CastboardStore.fonts &&
      window.CastboardStore.fonts();
    return s && s.manifest ? s.manifest : null;
  }

  function load() {
    if (ready) return ready;
    ready = fetch(BASE + 'manifest.json', { cache: 'no-cache' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var local = (j && Array.isArray(j.families)) ? j : null;
        var peer = peerManifest();
        // 取版本更高的一份（本机软件更新优先）
        var a = local || { version: 0, ranges: {}, families: [] };
        var b = peer || { version: 0, ranges: {}, families: [] };
        var chosen = Number(b.version) > Number(a.version) ? b : a;
        if (chosen.families.length) {
          data = chosen;
          index();
          inject();
          appliedVersion = Number(chosen.version) || 0;
        }
        if (local && Number(local.version) > Number(b.version) && window.CastboardStore) {
          window.CastboardStore.publish('fonts.manifest.set', { manifest: local });
        }
        try { window.dispatchEvent(new CustomEvent('castboard:fonts', { detail: { version: data.version } })); } catch (e) {}
        return data;
      })
      .catch(function () {
        try { window.dispatchEvent(new CustomEvent('castboard:fonts', { detail: { version: 0 } })); } catch (e) {}
        return data;
      });

    window.addEventListener('castboard:change', function () { adopt(peerManifest(), true); });
    window.addEventListener('castboard:sync', function () { adopt(peerManifest(), true); });
    return ready;
  }

  function families() { return data.families.slice(); }
  function family(id) { return byId[id] || null; }
  function variants(id) {
    var f = family(id);
    return f ? f.variants.slice() : [];
  }
  function variant(id, vid) {
    var vs = variants(id);
    for (var i = 0; i < vs.length; i++) if (vs[i].id === vid) return vs[i];
    return null;
  }

  /** 把 Layout 里的 font 对象解析成可直接写到 style 的 CSS。
   *  兼容旧数据：font.family 是普通 CSS 字体名时原样使用。 */
  function cssFor(font) {
    var f = font || {};
    var fam = String(f.family || '');
    if (fam.indexOf('cb:') !== 0) {
      return {
        family: fam,
        weight: f.weight || '',
        style: f.style || '',
        size: Number(f.size) || 0,
        color: f.color || ''
      };
    }
    var def = family(fam);
    if (!def) {
      // 清单还没加载完（或来自更新版本）：退回继承，不写死字体名
      return { family: '', weight: '', style: '', size: Number(f.size) || 0, color: f.color || '' };
    }
    var v = variant(fam, f.variant) || def.variants[0];
    return {
      family: '"' + def.css + '"',
      weight: v ? String(v.weight) : '400',
      style: v ? v.style : 'normal',
      size: Number(f.size) || 0,
      color: f.color || ''
    };
  }

  /** 家族 + 变体的显示名，供属性面板使用。 */
  function display(font) {
    var f = font || {};
    if (String(f.family || '').indexOf('cb:') !== 0) return String(f.family || '');
    var d = family(f.family), v = d ? variant(f.family, f.variant) : null;
    return (d ? d.name : f.family) + (v ? ' · ' + label(v) : '');
  }

  window.CastboardFonts = {
    load: load,
    ready: function () { return ready || load(); },
    families: families,
    family: family,
    variants: variants,
    variant: variant,
    cssFor: cssFor,
    display: display,
    label: label,
    version: function () { return data.version; }
  };

  load();
})();
