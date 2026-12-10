/* ============================================================
   Castboard · 控件库（照搬 Android AppWidget / Material You 模型）

   Android AppWidget 由三部分组成，这里一一对应：
     · AppWidgetProviderInfo（XML 元数据）→ 描述符字段
         id/name/category/icon/tint + minSize/maxSize/defaultSize（网格单元）
         + props（参数 schema，宿主据此生成配置界面）
     · RemoteViews（跨进程 UI 描述）→ render(el, size, ctx)
         同一控件按实际网格尺寸响应式切换密度（Android 12+ responsive
         layouts 的精髓）：compact / medium / expanded 三档
     · AppWidgetProvider（生命周期）→ update(node, el, ctx, size)
         每秒 tick 刷新内容（时间、传感器、路线…）

   定位 / 字体 / 锚点 / 可见性 / 层级由 layout-runtime 统一施加。
   size = { w: colSpan, h: rowSpan }，ctx = { now, sensors, route }。

   props schema 支持类型：
     bool（开关）、text（文本）、multiline（多行）、number（数字）、
     select（下拉，需 options）、color（颜色）、range（滑条，min/max/step）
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
    (kids || []).forEach(function (c) {
      if (c == null) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function q(n, s) { return n.querySelector(s); }
  function set(n, s, v) { var t = q(n, s); if (t) t.textContent = v; }

  // 尺寸密度：按实际网格单元数判定（响应式布局的断点）
  function density(size) {
    var cells = (size ? size.w : 1) * (size ? size.h : 1);
    if (cells <= 4) return 'compact';
    if (cells <= 12) return 'medium';
    return 'expanded';
  }

  /* AOSP DeskClock 原生 widget 的尺寸单位：舞台 1080px ≈ Pixel 411dp → 1dp ≈ 2.625px（见 client.css） */
  var WD = ['日', '一', '二', '三', '四', '五', '六'];
  function hm(now, h24) {
    var h = now.getHours(), m = now.getMinutes();
    if (!h24) { h = h % 12; if (h === 0) h = 12; return h + ':' + pad(m); }
    return pad(h) + ':' + pad(m);
  }

  var WIDGETS = [
    /* ------------- AOSP 原生：数字时钟（DeskClock res/layout/digital_widget.xml） -------------
       LinearLayout(vertical, top|center_horizontal)
         TextClock#clock   style=widget_big_thin（sans-serif-thin，白，阴影 #67000000 r2.75 dy2），
                           字号自适应撑满宽度，上限 widget_max_clock_font_size=88dp
         LinearLayout
           TextClock#date  style=widget_label（16sp，全大写）  + 闹钟图标 + TextView#nextAlarm
         ListView#world_city_list（世界时钟，marginTop 20dp）                                   */
    {
      id: 'aosp-digital', name: '数字时钟（原生）', category: 'native', icon: 'nest_clock_farsight_digital', tint: '#ffffff',
      minSize: [3, 2], maxSize: [12, 6], defaultSize: [8, 3],
      props: [
        { key: 'twentyFour', label: '24 小时制', type: 'bool', default: true },
        { key: 'nextAlarm', label: '下一个闹钟（留空不显示）', type: 'text', default: '' },
        { key: 'cities', label: '世界时钟（每行：城市名,时区偏移小时）', type: 'multiline', default: '' }
      ],
      render: function (d) {
        return el('div', { class: 'wgt wgt-native wgt-aosp-digital', html:
          '<div class="clk">00:00</div>' +
          '<div class="row"><span class="date">—</span><span class="alarm-ic"></span><span class="alarm"></span></div>' +
          '<div class="cities"></div>' });
      },
      update: function (n, d, ctx) {
        var now = ctx.now || new Date();
        set(n, '.clk', hm(now, d.props.twentyFour !== false));
        set(n, '.date', (now.getMonth() + 1) + '月' + now.getDate() + '日 周' + WD[now.getDay()]);
        var al = String(d.props.nextAlarm || '');
        set(n, '.alarm', al);
        var ic = q(n, '.alarm-ic'); if (ic) ic.style.display = al ? '' : 'none';
        var box = q(n, '.cities'); if (!box) return;
        var raw = String(d.props.cities || '');
        var utc = now.getTime() + now.getTimezoneOffset() * 60000;
        var rows = raw.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
        if (box.__raw !== raw) {
          box.__raw = raw; box.textContent = '';
          rows.forEach(function () {
            box.appendChild(el('div', { class: 'city' }, [el('span', { class: 'cn' }), el('span', { class: 'ct' })]));
          });
        }
        rows.forEach(function (s, i) {
          var p = s.split(/[,，]/), off = Number(p[1]) || 0;
          var t = new Date(utc + off * 3600000), row = box.children[i];
          if (!row) return;
          row.children[0].textContent = p[0] || '';
          row.children[1].textContent = hm(t, d.props.twentyFour !== false);
        });
      }
    },

    /* ------------- AOSP 原生：指针时钟（DeskClock res/layout/analog_appwidget.xml） -------------
       <AnalogClock dial=appwidget_clock_dial hand_hour=… hand_minute=… match_parent/>
       表盘与指针在 AOSP 里是位图，这里按 AnalogClock.onDraw 的几何重绘为 SVG：
       时针角度 = (h + m/60)·30°，分针角度 = (m + s/60)·6°，表盘等比居中。                       */
    {
      id: 'aosp-analog', name: '指针时钟（原生）', category: 'native', icon: 'schedule', tint: '#ffffff',
      minSize: [2, 2], maxSize: [8, 8], defaultSize: [4, 4],
      props: [
        { key: 'showSeconds', label: '显示秒针', type: 'bool', default: false }
      ],
      render: function () {
        var ticks = '';
        for (var i = 0; i < 12; i++) {
          var a = i * 30 * Math.PI / 180, r1 = i % 3 === 0 ? 37 : 40, r2 = 44;
          ticks += '<line x1="' + (50 + r1 * Math.sin(a)).toFixed(2) + '" y1="' + (50 - r1 * Math.cos(a)).toFixed(2) +
            '" x2="' + (50 + r2 * Math.sin(a)).toFixed(2) + '" y2="' + (50 - r2 * Math.cos(a)).toFixed(2) +
            '" class="' + (i % 3 === 0 ? 'tk tk-major' : 'tk') + '"/>';
        }
        return el('div', { class: 'wgt wgt-native wgt-aosp-analog', html:
          '<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">' +
          '<circle class="dial" cx="50" cy="50" r="47"/>' + ticks +
          '<line class="hh" x1="50" y1="50" x2="50" y2="27"/>' +
          '<line class="mh" x1="50" y1="50" x2="50" y2="14"/>' +
          '<line class="sh" x1="50" y1="56" x2="50" y2="12"/>' +
          '<circle class="hub" cx="50" cy="50" r="2.4"/></svg>' });
      },
      update: function (n, d, ctx) {
        var now = ctx.now || new Date();
        var h = now.getHours() % 12, m = now.getMinutes(), s = now.getSeconds();
        var rot = function (sel, deg) { var e = q(n, sel); if (e) e.setAttribute('transform', 'rotate(' + deg.toFixed(2) + ' 50 50)'); };
        rot('.hh', (h + m / 60) * 30);
        rot('.mh', (m + s / 60) * 6);
        rot('.sh', s * 6);
        var sh = q(n, '.sh'); if (sh) sh.style.display = d.props.showSeconds ? '' : 'none';
      }
    },

    /* ---------------- 时钟（信息类） ---------------- */
    {
      id: 'clock', name: '时钟', category: 'info', icon: 'schedule', tint: '#d0bcff',
      minSize: [2, 2], maxSize: [6, 4], defaultSize: [4, 3],
      props: [
        { key: 'twentyFour', label: '24 小时制', type: 'bool', default: true },
        { key: 'showSeconds', label: '显示秒', type: 'bool', default: false },
        { key: 'showDate', label: '显示日期', type: 'bool', default: false }
      ],
      render: function (d, size) {
        var den = density(size);
        var s = d.props.showSeconds ? '<span class="s">00</span>' : '';
        var date = d.props.showDate ? '<div class="d">—月—日 周—</div>' : '';
        return el('div', { class: 'wgt wgt-clock wgt-' + den, html:
          '<div class="t"><span class="h">08</span><span class="c">:</span><span class="m">24</span>' + s + '</div>' + date });
      },
      update: function (n, d, ctx) {
        var now = ctx.now || new Date();
        var h = now.getHours(), m = now.getMinutes(), s = now.getSeconds();
        if (!d.props.twentyFour && h > 12) h -= 12;
        if (h === 0 && !d.props.twentyFour) h = 12;
        set(n, '.h', pad(h)); set(n, '.m', pad(m)); set(n, '.s', pad(s));
        var ss = q(n, '.s');
        if (ss) ss.style.opacity = d.props.showSeconds ? '1' : '0';
        var dd = q(n, '.d');
        if (dd) {
          var wd = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
          dd.textContent = now.getMonth() + 1 + '月' + now.getDate() + '日 周' + wd;
        }
      }
    },

    /* ---------------- 日历（信息类） ---------------- */
    {
      id: 'calendar', name: '日历', category: 'info', icon: 'calendar_month', tint: '#a8c7fa',
      minSize: [2, 2], maxSize: [6, 6], defaultSize: [4, 4],
      props: [
        { key: 'events', label: '日程（每行一条）', type: 'multiline', default: '09:00 晨会\n18:30 健身' }
      ],
      render: function (d, size) {
        var den = density(size);
        return el('div', { class: 'wgt wgt-cal wgt-' + den, html:
          '<div class="big"><span class="n">—</span><span class="lbl">日</span></div>' +
          '<div class="list"></div>' });
      },
      update: function (n, d, ctx) {
        var now = ctx.now || new Date();
        var wd = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
        set(n, '.n', String(now.getDate()));
        set(n, '.lbl', now.getMonth() + 1 + '月 · 周' + wd);
        var list = q(n, '.list'); if (!list) return;
        var lines = String(d.props.events || '').split('\n').filter(Boolean);
        if (list.__evs !== (d.props.events || '')) {
          list.__evs = d.props.events || '';
          list.textContent = '';
          lines.forEach(function (ln) {
            var p = ln.split(' '); var time = p[0] || ''; var rest = p.slice(1).join(' ') || ln;
            list.appendChild(el('div', { class: 'ev' }, [
              el('span', { class: 'tm', text: time }), el('span', { class: 'tx', text: rest })
            ]));
          });
        }
      }
    },

    /* ---------------- 天气（信息类） ---------------- */
    {
      id: 'weather', name: '天气', category: 'info', icon: 'partly_cloudy_day', tint: '#9ee6b0',
      minSize: [2, 2], maxSize: [6, 4], defaultSize: [5, 4],
      props: [
        { key: 'city', label: '城市', type: 'text', default: '上海' },
        { key: 'temp', label: '温度', type: 'text', default: '14' },
        { key: 'desc', label: '天气描述', type: 'text', default: '晴' },
        { key: 'showDetail', label: '显示湿度/风', type: 'bool', default: false },
        { key: 'humidity', label: '湿度 %', type: 'text', default: '62' }
      ],
      render: function (d, size) {
        var den = density(size);
        var detail = d.props.showDetail
          ? '<div class="detail"><span class="h">湿度 ' + (d.props.humidity || '—') + '%</span></div>'
          : '';
        return el('div', { class: 'wgt wgt-weather wgt-' + den, html:
          '<div class="ic">☀</div>' +
          '<div class="main"><div class="city">' + (d.props.city || '') + '</div>' +
          '<div class="temp">' + (d.props.temp || '—') + '°</div><div class="desc">' + (d.props.desc || '') + '</div></div>' +
          detail });
      },
      update: function (n, d) {
        set(n, '.city', d.props.city || '');
        set(n, '.temp', (d.props.temp || '—') + '°');
        set(n, '.desc', d.props.desc || '');
        var h = q(n, '.detail .h'); if (h) h.textContent = '湿度 ' + (d.props.humidity || '—') + '%';
      }
    },

    /* ---------------- 健康（信息类，环形进度） ---------------- */
    {
      id: 'health', name: '健康', category: 'info', icon: 'favorite', tint: '#ffb4ab',
      minSize: [2, 2], maxSize: [4, 4], defaultSize: [3, 3],
      props: [
        { key: 'metric', label: '指标', type: 'select', options: [{ v: 'steps', l: '步数' }, { v: 'heart', l: '心率' }, { v: 'sleep', l: '睡眠' }], default: 'steps' },
        { key: 'value', label: '当前值', type: 'number', default: 8420 },
        { key: 'goal', label: '目标值', type: 'number', default: 10000 }
      ],
      render: function (d, size) {
        var den = density(size);
        return el('div', { class: 'wgt wgt-health wgt-' + den, html:
          '<svg class="ring" viewBox="0 0 100 100">' +
          '<circle class="bg" cx="50" cy="50" r="42"/>' +
          '<circle class="fg" cx="50" cy="50" r="42"/>' +
          '</svg>' +
          '<div class="mid"><span class="val">—</span><span class="unit">步</span></div>' +
          '<div class="cap">健康</div>' });
      },
      update: function (n, d) {
        var v = Number(d.props.value) || 0, g = Number(d.props.goal) || 1;
        var unit = { steps: '步', heart: 'bpm', sleep: 'h' }[d.props.metric] || '步';
        var cap = { steps: '步数', heart: '心率', sleep: '睡眠' }[d.props.metric] || '健康';
        set(n, '.val', String(v));
        set(n, '.unit', unit);
        set(n, '.cap', cap);
        var fg = q(n, '.fg'); if (fg) {
          var r = 42, C = 2 * Math.PI * r, pct = Math.max(0, Math.min(1, v / g));
          fg.style.strokeDasharray = C;
          fg.style.strokeDashoffset = C * (1 - pct);
        }
      }
    },

    /* ---------------- 媒体播放器（控制类） ---------------- */
    {
      id: 'media', name: '音乐', category: 'control', icon: 'music_note', tint: '#ffd7a8',
      minSize: [2, 2], maxSize: [6, 3], defaultSize: [4, 2],
      props: [
        { key: 'title', label: '曲名', type: 'text', default: '未在播放' },
        { key: 'artist', label: '艺术家', type: 'text', default: '—' },
        { key: 'playing', label: '播放中', type: 'bool', default: false }
      ],
      render: function (d, size) {
        var den = density(size);
        return el('div', { class: 'wgt wgt-media wgt-' + den, html:
          '<div class="art"></div>' +
          '<div class="txt"><div class="t1">' + (d.props.title || '') + '</div>' +
          '<div class="t2">' + (d.props.artist || '') + '</div></div>' +
          '<div class="ctrl"><button class="b prev">⏮</button><button class="b play">▶</button><button class="b next">⏭</button></div>' });
      },
      update: function (n, d) {
        set(n, '.t1', d.props.title || '');
        set(n, '.t2', d.props.artist || '');
        var p = q(n, '.play'); if (p) p.textContent = d.props.playing ? '⏸' : '▶';
        var art = q(n, '.art'); if (art) art.classList.toggle('spin', !!d.props.playing);
      }
    },

    /* ---------------- 快捷开关（控制类） ---------------- */
    {
      id: 'toggles', name: '快捷开关', category: 'control', icon: 'toggle_on', tint: '#b7e3a0',
      minSize: [2, 2], maxSize: [4, 4], defaultSize: [3, 3],
      props: [
        { key: 'wifi', label: 'Wi-Fi', type: 'bool', default: true },
        { key: 'bluetooth', label: '蓝牙', type: 'bool', default: false },
        { key: 'flashlight', label: '手电筒', type: 'bool', default: false },
        { key: 'dnd', label: '勿扰', type: 'bool', default: false }
      ],
      render: function (d, size) {
        var den = density(size);
        return el('div', { class: 'wgt wgt-toggles wgt-' + den, html:
          '<div class="row"><button class="tg" data-k="wifi"><span class="ic">📶</span><span class="lb">Wi-Fi</span></button>' +
          '<button class="tg" data-k="bluetooth"><span class="ic">🔵</span><span class="lb">蓝牙</span></button></div>' +
          '<div class="row"><button class="tg" data-k="flashlight"><span class="ic">🔦</span><span class="lb">手电筒</span></button>' +
          '<button class="tg" data-k="dnd"><span class="ic">🌙</span><span class="lb">勿扰</span></button></div>' });
      },
      update: function (n, d) {
        var keys = ['wifi', 'bluetooth', 'flashlight', 'dnd'];
        keys.forEach(function (k) {
          var b = n.querySelector('.tg[data-k="' + k + '"]');
          if (b) b.classList.toggle('on', !!d.props[k]);
        });
      }
    },

    /* ---------------- 待办清单（集合类） ---------------- */
    {
      id: 'tasks', name: '待办清单', category: 'collection', icon: 'checklist', tint: '#c9a6ff',
      minSize: [2, 3], maxSize: [6, 8], defaultSize: [4, 5],
      props: [
        { key: 'items', label: '待办（每行一条，☑前缀=完成）', type: 'multiline', default: '☐ 买牛奶\n☑ 回邮件\n☐ 取快递' }
      ],
      render: function (d, size) {
        var den = density(size);
        return el('div', { class: 'wgt wgt-tasks wgt-' + den, html:
          '<div class="head">待办</div><div class="list"></div>' });
      },
      update: function (n, d) {
        var list = q(n, '.list'); if (!list) return;
        var raw = String(d.props.items || '');
        if (list.__items !== raw) {
          list.__items = raw;
          list.textContent = '';
          raw.split('\n').filter(Boolean).forEach(function (ln) {
            var done = /^\s*☑/.test(ln);
            var txt = ln.replace(/^\s*[☑☐]\s*/, '');
            list.appendChild(el('div', { class: 'item' + (done ? ' done' : '') }, [
              el('span', { class: 'chk', text: done ? '✓' : '' }),
              el('span', { class: 'tx', text: txt })
            ]));
          });
        }
      }
    },

    /* ---------------- 相册（集合类） ---------------- */
    {
      id: 'photos', name: '相册', category: 'collection', icon: 'photo_library', tint: '#9ad0ff',
      minSize: [2, 2], maxSize: [6, 6], defaultSize: [4, 4],
      props: [
        { key: 'count', label: '照片张数', type: 'number', default: 4 }
      ],
      render: function (d, size) {
        var den = density(size);
        return el('div', { class: 'wgt wgt-photos wgt-' + den, html: '<div class="grid"></div>' });
      },
      update: function (n, d) {
        var grid = q(n, '.grid'); if (!grid) return;
        var c = Math.max(0, Math.min(12, Number(d.props.count) || 0));
        if (grid.__c !== c) {
          grid.__c = c;
          grid.textContent = '';
          var palette = ['#ffd7a8', '#9ee6b0', '#a8c7fa', '#ffb4ab', '#c9a6ff', '#9ad0ff'];
          for (var i = 0; i < c; i++) {
            var cell = el('div', { class: 'ph' });
            cell.style.background = palette[i % palette.length];
            grid.appendChild(cell);
          }
        }
      }
    },

    /* ---------------- 通勤路线（混合类） ---------------- */
    {
      id: 'commute', name: '通勤', category: 'info', icon: 'route', tint: '#ffb4ab',
      minSize: [4, 3], maxSize: [12, 8], defaultSize: [8, 6],
      props: [
        { key: 'from', label: '起点', type: 'text', default: '家' },
        { key: 'to', label: '终点', type: 'text', default: '公司' },
        { key: 'eta', label: '预计用时', type: 'text', default: '28 MIN' },
        { key: 'distance', label: '距离', type: 'text', default: '11.4 km' }
      ],
      render: function (d, size) {
        var den = density(size);
        return el('div', { class: 'wgt wgt-commute wgt-' + den, html:
          '<svg viewBox="0 0 100 60" preserveAspectRatio="none"><path class="route" d="M8 50 C30 44 40 20 60 18 S85 10 92 8"/><circle class="a" cx="8" cy="50" r="2.4"/><circle class="b" cx="92" cy="8" r="2.4"/></svg>' +
          '<div class="m-head"><span class="from">' + (d.props.from || '') + '</span><span class="arr">→</span><span class="to">' + (d.props.to || '') + '</span></div>' +
          '<div class="m-meta"><span class="eta">—</span><span class="dist">—</span></div>' });
      },
      update: function (n, d, ctx) {
        set(n, '.from', d.props.from || ''); set(n, '.to', d.props.to || '');
        set(n, '.eta', d.props.eta || '—'); set(n, '.dist', d.props.distance || '—');
        if (ctx.route && ctx.route.pointsWgs84) set(n, '.eta', (ctx.route.pointsWgs84.length) + ' pts');
      }
    }
  ];

  function get(id) {
    for (var i = 0; i < WIDGETS.length; i++) if (WIDGETS[i].id === id) return WIDGETS[i];
    return null;
  }

  // 旧控件类型 → 新控件类型（兼容历史保存的布局，避免全屏只剩一两个控件）
  var LEGACY = {
    date: 'calendar', map: 'commute', radar: 'toggles', text: 'tasks', spacer: 'photos'
  };
  function migrate(type) { return get(type) ? type : (LEGACY[type] || type); }

  window.CastboardWidgets = {
    list: WIDGETS,
    get: get,
    migrate: migrate,
    density: density,
    create: function (elData, ctx) {
      var w = get(elData.type);
      if (!w) return null;
      var size = { w: Number(elData.colSpan) || 1, h: Number(elData.rowSpan) || 1 };
      var node = w.render(elData, size, ctx || {});
      if (node && node.setAttribute) {
        node.setAttribute('data-cb-widget', elData.type);
        node.setAttribute('data-cb-size', size.w + 'x' + size.h);
      }
      return node;
    },
    update: function (node, elData, ctx) {
      var w = get(elData.type);
      if (!w || !w.update) return;
      var size = { w: Number(elData.colSpan) || 1, h: Number(elData.rowSpan) || 1 };
      w.update(node, elData, ctx || {}, size);
    }
  };
})();
