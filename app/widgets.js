/* ============================================================
   Castboard · 控件库（Widgets）
   手机主屏式的可渲染控件。每个控件 = 描述符 + render + update：
     - render(el, ctx)  → 返回一个 DOM 节点（内容只管自己）
     - update(node, el, ctx) → 每帧/每秒刷新内容（时间、雷达、天气…）
   定位 / 字体 / 锚点 / 可见性 / 层级由 layout-runtime 统一施加。
   ctx = { now: Date, sensors: {...}, route: {...} }
   ============================================================ */
(function () {
  'use strict';

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k === 'html') n.innerHTML = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function q(n, s) { return n.querySelector(s); }
  function set(n, s, v) { var t = q(n, s); if (t) t.textContent = v; }

  var WIDGETS = [
    {
      id: 'clock', name: '时钟', color: '#d0bcff',
      defaults: { colSpan: 4, rowSpan: 3, props: { twentyFour: true, showSeconds: false } },
      props: [
        { key: 'twentyFour', label: '24 小时制', type: 'bool' },
        { key: 'showSeconds', label: '显示秒', type: 'bool' }
      ],
      render: function () {
        return el('div', { class: 'wgt wgt-clock', html:
          '<div class="t"><span class="h">08</span><span class="c">:</span><span class="m">24</span><span class="s">00</span></div>' });
      },
      update: function (n, d, ctx) {
        var now = ctx.now || new Date();
        var h = now.getHours(), m = now.getMinutes(), s = now.getSeconds();
        if (!d.props.twentyFour && h > 12) h -= 12;
        if (h === 0 && !d.props.twentyFour) h = 12;
        set(n, '.h', pad(h)); set(n, '.m', pad(m)); set(n, '.s', pad(s));
        var ss = q(n, '.s');
        if (ss) ss.style.opacity = d.props.showSeconds ? '1' : '0';
      }
    },
    {
      id: 'date', name: '日期', color: '#a8c7fa',
      defaults: { colSpan: 4, rowSpan: 1, props: { locale: 'zh-CN' } },
      props: [ { key: 'locale', label: '地区 locale', type: 'text' } ],
      render: function () {
        return el('div', { class: 'wgt wgt-date', html:
          '<div class="d1">—</div><div class="d2">—</div>' });
      },
      update: function (n, d, ctx) {
        var now = ctx.now || new Date();
        var wd = ['周日','周一','周二','周三','周四','周五','周六'][now.getDay()];
        set(n, '.d1', now.getFullYear() + ' 年 ' + (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日 ' + wd);
        var wk = Math.ceil(((now - new Date(now.getFullYear(), 0, 1)) / 864e5 + new Date(now.getFullYear(), 0, 1).getDay() + 1) / 7);
        set(n, '.d2', '第 ' + wk + ' 周');
      }
    },
    {
      id: 'weather', name: '天气', color: '#9ee6b0',
      defaults: { colSpan: 5, rowSpan: 4, props: { city: '上海' } },
      props: [
        { key: 'city', label: '城市', type: 'text' },
        { key: 'temp', label: '温度', type: 'text' },
        { key: 'desc', label: '天气描述', type: 'text' }
      ],
      render: function (d) {
        return el('div', { class: 'wgt wgt-weather', html:
          '<div class="city">' + (d.props.city || '') + '</div>' +
          '<div class="temp">—°</div><div class="desc">—</div>' });
      },
      update: function (n, d) {
        if (d.props.temp) set(n, '.temp', d.props.temp + '°');
        if (d.props.desc) set(n, '.desc', d.props.desc);
        set(n, '.city', d.props.city || '');
      }
    },
    {
      id: 'map', name: '通勤地图', color: '#ffb4ab',
      defaults: { colSpan: 12, rowSpan: 8, props: { from: '家', to: '公司', eta: '—', distance: '—' } },
      props: [
        { key: 'from', label: '起点', type: 'text' },
        { key: 'to', label: '终点', type: 'text' },
        { key: 'eta', label: '预计用时', type: 'text' },
        { key: 'distance', label: '距离', type: 'text' }
      ],
      render: function (d) {
        return el('div', { class: 'wgt wgt-map', html:
          '<svg viewBox="0 0 100 60" preserveAspectRatio="none"><path class="route" d="M8 50 C30 44 40 20 60 18 S85 10 92 8"/><circle class="a" cx="8" cy="50" r="2.4"/><circle class="b" cx="92" cy="8" r="2.4"/></svg>' +
          '<div class="m-head"><span class="from">' + (d.props.from || '') + '</span><span class="arr">→</span><span class="to">' + (d.props.to || '') + '</span></div>' +
          '<div class="m-meta"><span class="eta">—</span><span class="dist">—</span></div>' });
      },
      update: function (n, d, ctx) {
        set(n, '.from', d.props.from || ''); set(n, '.to', d.props.to || '');
        set(n, '.eta', d.props.eta || '—'); set(n, '.dist', d.props.distance || '—');
        if (ctx.route && ctx.route.pointsWgs84) set(n, '.eta', (ctx.route.pointsWgs84.length) + ' pts');
      }
    },
    {
      id: 'text', name: '文本', color: '#ffd7a8',
      defaults: { colSpan: 6, rowSpan: 2, props: { content: '在这里输入文字' } },
      props: [ { key: 'content', label: '内容', type: 'multiline' } ],
      render: function (d) {
        return el('div', { class: 'wgt wgt-text', text: d.props.content || '' });
      },
      update: function (n, d) { n.textContent = d.props.content || ''; }
    },
    {
      id: 'radar', name: '雷达存在', color: '#b7e3a0',
      defaults: { colSpan: 3, rowSpan: 2, props: { sensor: 'presence' } },
      props: [ { key: 'sensor', label: '传感器键', type: 'text' } ],
      render: function () {
        return el('div', { class: 'wgt wgt-radar', html:
          '<div class="dot"></div><div class="lbl">无人</div>' });
      },
      update: function (n, d, ctx) {
        var v = ctx.sensors && ctx.sensors[d.props.sensor || 'presence'];
        var present = v && (v.value === 'home' || v.value === true || v.value === 'present');
        set(n, '.lbl', present ? '有人' : '无人');
        var dot = q(n, '.dot');
        if (dot) dot.className = 'dot ' + (present ? 'on' : '');
      }
    },
    {
      id: 'spacer', name: '占位块', color: '#8f8f8f',
      defaults: { colSpan: 3, rowSpan: 3, props: {} },
      props: [],
      render: function () { return el('div', { class: 'wgt wgt-spacer' }); },
      update: function () { }
    }
  ];

  function get(id) {
    for (var i = 0; i < WIDGETS.length; i++) if (WIDGETS[i].id === id) return WIDGETS[i];
    return null;
  }

  window.CastboardWidgets = {
    list: WIDGETS,
    get: get,
    create: function (elData, ctx) {
      var w = get(elData.type);
      if (!w) return null;
      var node = w.render(elData, ctx || {});
      if (node && node.setAttribute) node.setAttribute('data-cb-widget', elData.type);
      return node;
    },
    update: function (node, elData, ctx) {
      var w = get(elData.type);
      if (w && w.update) w.update(node, elData, ctx || {});
    }
  };
})();
