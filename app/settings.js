/* ============================================================
   Castboard · 设置面板
   左侧标签栏：General（语言 / 界面字体）、About（检查更新 / 作者信息）。
   入口是设备侧栏底部右对齐的齿轮按钮（由 devices.js 创建）。
   ============================================================ */
(function () {
  'use strict';

  var T = window.CastboardI18n;
  var F = window.CastboardFonts;
  var $ = function (id) { return document.getElementById(id); };
  var REPO = 'https://github.com/DWTornier/Castboard';
  var VERSION = '0.1.0';

  var FONT_LABELS = { system: ['系统默认', 'System default'] };
  var overlay = null, tab = 'general';

  function el(tag, cls, kids) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    (kids || []).forEach(function (c) {
      if (c == null) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }
  function icon(name) { return el('span', 'material-symbols-rounded', [name]); }
  function lang() { return T && T.get() === 'en' ? 'en' : 'zh'; }
  function tl(pair) { return pair[lang() === 'en' ? 1 : 0]; }

  function fontKey() {
    try { return localStorage.getItem('castboard.font') || 'system'; } catch (e) { return 'system'; }
  }
  function isMirror() { return /[?&]mirror=1/.test(location.search); }

  /* 界面字体从内置字体库里选，按 ID 应用；不列任何系统字体。 */
  function fontOptions() {
    var opts = [{ value: 'system', label: tl(FONT_LABELS.system) }];
    (F ? F.families() : []).forEach(function (d) {
      opts.push({ value: d.id, label: d.name + (d.category ? ' · ' + d.category : '') });
    });
    return opts;
  }
  function applyFont(key) {
    try { localStorage.setItem('castboard.font', key); } catch (e) {}
    if (isMirror()) return; // 镜子画面由 Layout 自己的字体设置控制
    if (key === 'system') { document.body.style.fontFamily = ''; return; }
    var d = F && F.family(key);
    if (!d) { document.body.style.fontFamily = ''; return; }
    document.body.style.fontFamily = '"' + d.css + '"';
    document.body.style.fontWeight = '400';
  }

  function sectionTitle(text) { return el('div', 'dv-dialog-sec', [text]); }
  function row(label, control, hint) {
    var r = el('div', 'st-row');
    r.appendChild(el('label', 'st-row-label', [label]));
    r.appendChild(control);
    if (hint) r.appendChild(el('div', 'st-row-hint', [hint]));
    return r;
  }

  function buildGeneral() {
    var box = el('div', 'st-pane');

    var seg = el('div', 'st-segmented');
    [['zh', lang() === 'en' ? 'Chinese (Simplified)' : '简体中文'], ['en', 'English']].forEach(function (p) {
      var b = el('button', 'st-seg' + (lang() === p[0] ? ' on' : ''), [p[1]]);
      b.addEventListener('click', function () { if (T) T.set(p[0]); renderBody(); });
      seg.appendChild(b);
    });
    box.appendChild(row(tl(['语言', 'Language']), seg, T ? T.t('languageHint') : ''));

    var sel = el('select', 'st-select');
    fontOptions().forEach(function (o) {
      var op = el('option', null, [o.label]);
      op.value = o.value;
      if (o.value === fontKey()) op.selected = true;
      sel.appendChild(op);
    });
    sel.addEventListener('change', function () { applyFont(this.value); });
    box.appendChild(row(tl(['字体', 'Interface font']), sel, T ? T.t('fontHint') : ''));

    box.appendChild(el('div', 'st-font-preview', [
      lang() === 'en' ? 'Castboard · 12:24 · Hello, world' : 'Castboard · 12:24 · 你好 Hello'
    ]));

    var v = F ? F.version() : 0;
    box.appendChild(el('div', 'st-font-lib', [
      icon('font_download'),
      el('span', null, [
        (lang() === 'en' ? 'Bundled font library · v' : '内置字体库 · v') + v + ' · ' +
        (F ? F.families().length : 0) + (lang() === 'en' ? ' families (synced over LAN)' : ' 个家族（局域网已同步）')
      ])
    ]));
    return box;
  }

  function buildAbout() {
    var box = el('div', 'st-pane');
    box.appendChild(el('div', 'st-about-hero', [
      icon('frame_person'),
      el('div', 'st-about-name', ['Castboard']),
      el('div', 'st-about-tag', [lang() === 'en' ? 'A display that adapts to whoever is in front of it.' : '一块会感知面前是谁的展示屏。'])
    ]));

    box.appendChild(sectionTitle(T ? T.t('checkUpdates') : 'Check for updates'));
    box.appendChild(el('div', 'st-kv', [el('span', null, [T ? T.t('currentVersion') : 'Current version']), el('b', null, ['v' + VERSION])]));
    var upd = el('button', 'btn primary', [T ? T.t('checkUpdates') : 'Check for updates']);
    var status = el('div', 'st-row-hint', ['']);
    upd.addEventListener('click', function () {
      status.textContent = lang() === 'en' ? 'Checking…' : '正在检查…';
      fetch('https://api.github.com/repos/DWTornier/Castboard/releases/latest')
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (!j || !j.tag_name) { status.textContent = lang() === 'en' ? 'Could not reach GitHub. Open the releases page instead.' : '无法访问 GitHub，请打开 Releases 页面查看。'; return; }
          var latest = String(j.tag_name).replace(/^v/, '');
          status.textContent = latest === VERSION
            ? (lang() === 'en' ? 'You are on the latest release.' : '当前已是最新版本。')
            : (lang() === 'en' ? 'New release available: ' + j.tag_name : '发现新版本：' + j.tag_name);
        })
        .catch(function () { status.textContent = lang() === 'en' ? 'Network unavailable. Open the releases page instead.' : '网络不可用，请打开 Releases 页面查看。'; });
    });
    box.appendChild(el('div', 'st-about-actions', [upd, link(REPO + '/releases', 'Releases')]));
    box.appendChild(status);

    box.appendChild(sectionTitle(T ? T.t('author') : 'Author'));
    box.appendChild(el('div', 'st-kv', [el('span', null, [T ? T.t('author') : 'Author']), el('b', null, ['DWTornier'])]));
    box.appendChild(el('div', 'st-row-hint', [lang() === 'en' ? 'Designed and maintained by DWTornier.' : '由 DWTornier 独立设计与维护。']));
    box.appendChild(el('div', 'st-about-actions', [link(REPO, lang() === 'en' ? 'Project home' : '项目主页')]));
    return box;
  }

  function link(href, text) {
    var a = el('a', 'st-link', [text]);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.addEventListener('click', function (e) { e.stopPropagation(); });
    return a;
  }

  function close() { if (overlay) { overlay.remove(); overlay = null; } }

  var NAV = [
    { key: 'general', icon: 'tune', label: function () { return T ? T.t('general') : 'General'; } },
    { key: 'about', icon: 'info', label: function () { return T ? T.t('about') : 'About'; } }
  ];

  function buildNav() {
    var nav = el('div', 'st-set-nav');
    NAV.forEach(function (n) {
      var b = el('button', 'st-nav-item' + (tab === n.key ? ' on' : ''));
      b.setAttribute('data-tab', n.key);
      b.appendChild(icon(n.icon));
      b.appendChild(el('span', null, [n.label()]));
      b.addEventListener('click', function () { tab = n.key; renderBody(); });
      nav.appendChild(b);
    });
    return nav;
  }

  function renderBody() {
    if (!overlay) return;
    var navRoot = overlay.querySelector('.st-set-main');
    if (navRoot) {
      var oldNav = navRoot.querySelector('.st-set-nav');
      if (oldNav) oldNav.replaceWith(buildNav());
    }
    var body = $('stSetBody');
    if (!body) return;
    body.textContent = '';
    body.appendChild(tab === 'general' ? buildGeneral() : buildAbout());
    if (T && T.apply) T.apply();
  }

  function open() {
    close();
    tab = 'general';
    overlay = el('div', 'dv-overlay');
    var dlg = el('div', 'dv-dialog st-dialog');

    var head = el('div', 'st-set-head', [icon('settings'), el('span', null, [T ? T.t('settings') : 'Settings'])]);
    var x = el('button', 'icn st-set-close');
    x.appendChild(icon('close'));
    x.addEventListener('click', close);
    head.appendChild(x);
    dlg.appendChild(head);

    var main = el('div', 'st-set-main');
    main.appendChild(buildNav());
    var content = el('div', 'st-set-content');
    var body = el('div', 'st-set-body');
    body.id = 'stSetBody';
    content.appendChild(body);
    main.appendChild(content);
    dlg.appendChild(main);

    var foot = el('div', 'st-set-foot');
    var done = el('button', 'btn primary', [T ? T.t('close') : 'Close']);
    done.addEventListener('click', close);
    foot.appendChild(done);
    dlg.appendChild(foot);

    overlay.appendChild(dlg);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    document.body.appendChild(overlay);
    renderBody();
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('#dvSettings');
    if (b) { e.stopPropagation(); open(); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  window.addEventListener('castboard:langchange', function () { if (overlay) renderBody(); });
  window.addEventListener('castboard:fonts', function () { if (overlay) renderBody(); });

  window.CastboardSettings = { open: open, close: close };
  applyFont(fontKey());
})();
