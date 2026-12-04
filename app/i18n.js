/* ============================================================
   Castboard · i18n（中文 / English）
   采用「运行时 DOM 翻译」：不改动各模块里的中文原文，而是按字典
   替换文本节点与 placeholder / title / data-tip / aria-label。
   MutationObserver 负责翻译后续动态生成的节点（侧栏重建、制作器重绘等）。
   每个节点记住原文，切换语言时从原文重新生成，避免二次翻译。
   ============================================================ */
(function () {
  'use strict';

  var ZE = {
    // 窗口控制
    '进入全屏（镜子模式）': 'Enter Fullscreen',
    '进入全屏': 'Enter Fullscreen',
    '进入全屏': 'Enter Fullscreen',
    '拖动调整侧栏宽度': 'Drag to resize the sidebar',
    '最大化（拉大主界面窗口）': 'Maximize',
    '最小化': 'Minimize', '最大化': 'Maximize', '还原': 'Restore', '关闭': 'Close',
    // 结构标题
    '设备': 'Devices', '制作器': 'Studio', '控件库': 'Widgets', '属性': 'Properties',
    '设置': 'Settings', '通用': 'General', '关于': 'About',
    '字体家族': 'Font family', '字体变体': 'Variant',
    '默认（继承）': 'Default (inherit)', '（旧数据）': '(legacy)',
    '已同步': 'Synced',
    '点控件库里的控件即可加入画布，拖到想要的位置、拉右下角改大小；右侧改属性。改动会实时同步，点「进入全屏」查看展示效果（Esc 返回）。':
      'Click a widget to add it to the canvas, drag to position, pull the bottom-right corner to resize. Edit properties on the right. Changes sync live — hit Enter Fullscreen to preview (Esc to return).',
    '语言': 'Language', '字体': 'Font', '检查更新': 'Check for updates', '作者信息': 'Author',
    // 制作器
    'Layout 名称': 'Layout name', '保存并同步': 'Save & Sync',
    '逻辑规则 (JSON)': 'Automation rules (JSON)', '插入示例规则': 'Insert sample rules',
    '名称': 'Name', '列 col': 'Column col', '列': 'Column', '行 row': 'Row row', '行': 'Row',
    '占列 colSpan': 'Column span colSpan', '占列': 'Column span',
    '占行 rowSpan': 'Row span rowSpan', '占行': 'Row span',
    '对齐锚点': 'Anchor', '可见': 'Visible', '层级 z': 'Layer z', '层级': 'Layer',
    '字体 family': 'Font family', '字号 px（0=默认）': 'Font size px (0 = auto)',
    '字号 px（0 = 用原设计）': 'Font size px (0 = design default)',
    '字重': 'Font weight', '颜色': 'Color',
    '参与反射避让': 'Reflection avoidance', '避让强度': 'Avoidance strength',
    '删除控件': 'Delete widget', '删除元素': 'Delete element',
    '从控件库点一个控件，或点画布里的元素': 'Pick a widget from the library, or click an element on the canvas',
    '从左侧或画布选择一个元素': 'Pick an element from the library or canvas',
    '类型：': 'Type: ', '地区 locale': 'Locale',
    '24 小时制': '24-hour clock', '显示秒': 'Show seconds',
    '城市': 'City', '温度': 'Temperature', '天气描述': 'Condition',
    '起点': 'Origin', '终点': 'Destination', '预计用时': 'ETA', '距离': 'Distance',
    '内容': 'Content', '文本内容': 'Text content', '传感器键': 'Sensor key',
    '自定义文本': 'Custom text', '避让': 'Avoidance',
    // 控件库
    '时钟': 'Clock', '日期': 'Date', '天气': 'Weather', '通勤地图': 'Commute Map',
    '文本': 'Text', '雷达存在': 'Presence Radar', '占位块': 'Spacer',
    '早上好': 'Good morning', '晴': 'Clear', '上海': 'Shanghai', '家': 'Home', '公司': 'Work',
    '在这里输入文字': 'Type something here',
    // 硬件种类
    '人体存在雷达（LD2450 · presence）': 'Presence radar (LD2450 · presence)',
    '人体存在雷达': 'Presence radar', '串口传感器': 'Serial sensor',
    '摄像头': 'Camera', '麦克风': 'Microphone', '湿度': 'Humidity',
    '光照': 'Light', '定位': 'Location', '传感器 / 雷达': 'Sensors / Radar',
    '已发现传感器：': 'Discovered sensor: ',
    '自定义传感器 key（如 co2 / pm25）': 'Custom sensor key (e.g. co2 / pm25)',
    '传感器 ': 'Sensor ', '传感器': 'Sensor',
    '实时画面': 'Live video', '实时音频': 'Live audio', '实时数据': 'Live data',
    '实时坐标': 'Live coordinates', '实时数值': 'Live value',
    '坐标/位置': 'Position', '音量波形': 'Audio level', '实时': 'Live',
    '摄像头 ': 'Camera ', '麦克风 ': 'Microphone ',
    // 状态
    '有人': 'Present', '无人': 'Absent', '暂无数据': 'No data', '暂无设备': 'No devices',
    '暂无传感器状态': 'No sensor state', '在线': 'Online', '离线': 'Offline',
    '右键此设备添加硬件': 'Right-click this device to add hardware',
    '添加硬件 — ': 'Add hardware — ', '添加硬件': 'Add hardware', ' 添加硬件': ' Add hardware',
    '移除该硬件': 'Remove hardware', ' 移除该硬件': ' Remove hardware',
    '全屏展示（镜子）': 'Show fullscreen', ' 全屏展示（镜子）': ' Show fullscreen',
    '全屏展示': 'Show fullscreen', ' 全屏展示': ' Show fullscreen',
    '收起': 'Collapse', '展开': 'Expand', '取消': 'Cancel', '添加': 'Add', '移除': 'Remove',
    '（本机）': '(This device)', '（远程）': '(Remote)', '本机 · ': 'This device · ',
    '本机节点未启动：请在 Castboard 目录运行 node castboard-node.mjs':
      'Local node offline — run node castboard-node.mjs inside the Castboard folder',
    '未发现摄像头': 'No camera found', '未发现麦克风': 'No microphone found',
    '枚举失败（需安全上下文且授权）': 'Enumeration failed (secure context + permission required)',
    '枚举失败': 'Enumeration failed',
    '当前环境不支持摄像头采集': 'Camera capture is not available in this environment',
    '当前环境不支持枚举摄像头': 'Device enumeration is not available in this environment',
    '当前环境不支持枚举麦克风': 'Device enumeration is not available in this environment',
    '当前环境不支持麦克风采集': 'Microphone capture is not available in this environment',
    '摄像头不可用：': 'Camera unavailable: ', '麦克风不可用：': 'Microphone unavailable: ',
    '远程设备的摄像头需在其本机添加并预览': 'Cameras on remote devices must be added and previewed on that machine',
    '远程设备的麦克风需在其本机添加并预览': 'Microphones on remote devices must be added and previewed on that machine',
    // 预览
    '目标 ': 'Targets ', '更新 ': 'Updated ', '距离 ': 'Distance ',
    '切换到日间模式': 'Switch to day mode', '切换到夜间模式': 'Switch to night mode',
    // 日期拼接
    ' 年 ': '/', ' 月 ': '/', ' 日 ': ' ',
    '周一': 'Mon', '周二': 'Tue', '周三': 'Wed', '周四': 'Thu',
    '周五': 'Fri', '周六': 'Sat', '周日': 'Sun',
    '第 ': 'Week ', ' 周': '',
    // 其它管理面板
    '绑定': 'Bind', '绑定：': 'Bound: ', '显示': 'Display', '控制': 'Control',
    '无': 'None', '隐藏': 'Hidden', '未命名 Layout': 'Untitled Layout',
    '(保存时生成)': '(generated on save)', '(已删除)': '(deleted)',
    '— 不绑定 —': '— Unbound —', '已同步': 'Synced', '节点未连接': 'Node offline',
    '台': ' devices', ' 台': ' devices', '项': ' items', ' 项': ' items',
    '清空本地状态并重新拉取？': 'Reset local state and resync?',
    '删除这个 Layout？相关绑定也会解除。': 'Delete this layout? Its bindings will be removed too.',
    'JSON 解析失败：': 'Invalid JSON: ', '规则 JSON 解析失败：': 'Invalid rules JSON: ',
    'JSON 超过 60KB，请精简': 'JSON exceeds 60 KB — please trim it',
    '规则必须是数组': 'Rules must be an array', '必须是对象': 'Must be an object',
    '设为控制端': 'Set as controller', '全屏 Dashboard': 'Fullscreen dashboard',
    '全屏展示': 'Fullscreen', '还没有 Layout': 'No layouts yet', '新建': 'New',
    '保存并重新同步': 'Save & resync', '发布本机': 'Announce', '立即拉取': 'Pull now',
    '退出全屏': 'Exit fullscreen', '清空本地状态': 'Reset local state',
    '重新发现': 'Rediscover', '添加设备': 'Add device', '添加局域网设备': 'Add LAN device',
    '局域网 Castboards': 'LAN Castboards', '控制端': 'Controller', '我的设备': 'My devices',
    '传感器状态': 'Sensor state', '模拟：人离开': 'Simulate: away', '模拟：人来了': 'Simulate: home',
    '节点地址': 'Node host', '节点端口': 'Node port',
    '组键（同一个家的设备必须一致）': 'Group key (must match across your home)',
    '设备名': 'Device name', '角色': 'Role',
    '额外可直连地址（跨网段，每行一个）': 'Extra direct endpoints (one per line)',
    '连接': 'Connection', '同子网自动发现；跨 WiFi 手动加一台后，节点会互传整张网。':
      'Auto-discovered on the same subnet. Add one peer manually across Wi-Fi and the whole mesh is shared.',
    '真实使用时由外部传感器/网关发布 sensor.set 事件，规则引擎自动重排。':
      'In production, sensors publish sensor.set events and the rule engine rearranges the layout.',
    '编辑 Layout': 'Edit layout', '内容 (JSON，高级)': 'Content (JSON, advanced)',
    '打开网格编辑器': 'Open grid editor', '删除': 'Delete',
    '留空自动命名': 'Leave blank for auto name', '主用': 'Primary', '事件流': 'Event stream',
    'LAN 直连': 'LAN direct', '事件端点：': 'Event endpoint: ', ' ｜ 本机节点：': ' | Local node: ',
    ' · 待发 ': ' · pending ', ' · peers ': ' · peers ', ' · 候选 ': ' · candidates ',
    ' · 未上报 uid': ' · no uid reported', ' · 本机代理': ' · local proxy',
    ' · 类型: ': ' · type: ', ' 个点 · ': ' pts · ', ' 家可用': ' available',
    '未发现有效控制端（同组 · 非本机 · 5 分钟内有心跳）':
      'No eligible controller (same group, remote, heartbeat within 5 min)',
    '暂未发现其他 Castboard（同子网会自动出现）':
      'No other Castboard found yet (same-subnet peers appear automatically)',
    'Castboard 控制面板 (C)': 'Castboard control panel (C)',
    '设置界面': 'Settings', '检查更新': 'Check for updates'
  };

  // 设置面板专用词条（按 key 取，不受运行时替换影响）
  var L = {
    settings: ['设置', 'Settings'],
    general: ['通用', 'General'],
    about: ['关于', 'About'],
    language: ['界面语言', 'Language'],
    languageHint: ['切换后界面立即生效，偏好会保存在本机。', 'Applies instantly and is stored locally.'],
    font: ['界面字体', 'Interface font'],
    fontHint: ['只影响客户端界面；展示画面仍使用布局里设置的字体。',
      'Affects the client shell only. The display keeps the fonts defined in your layout.'],
    systemFont: ['系统默认', 'System default'],
    checkUpdates: ['检查更新', 'Check for updates'],
    currentVersion: ['当前版本', 'Current version'],
    author: ['作者', 'Author'],
    builtBy: ['由 DWTornier 独立设计与维护。', 'Designed and maintained by DWTornier.'],
    projectHome: ['项目主页', 'Project home'],
    close: ['关闭', 'Close']
  };

  var lang = 'zh';
  try { lang = localStorage.getItem('castboard.lang') === 'en' ? 'en' : 'zh'; } catch (e) {}

  var zhKeys = Object.keys(ZE).sort(function (a, b) { return b.length - a.length; });
  var enKeys = Object.keys(ZE).sort(function (a, b) { return ZE[b].length - ZE[a].length; });
  var EZ = {};
  Object.keys(ZE).forEach(function (k) { EZ[ZE[k]] = k; });

  function toEn(s) {
    var out = s;
    for (var i = 0; i < zhKeys.length; i++) {
      var k = zhKeys[i];
      if (out.indexOf(k) >= 0) out = out.split(k).join(ZE[k]);
    }
    return out;
  }
  function toZh(s) {
    var out = s;
    for (var i = 0; i < enKeys.length; i++) {
      var k = enKeys[i], v = ZE[k];
      if (v && out.indexOf(v) >= 0) out = out.split(v).join(k);
    }
    return out;
  }
  function tr(s) { return lang === 'en' ? toEn(s) : toZh(s); }

  var ATTRS = ['placeholder', 'title', 'data-tip', 'aria-label'];
  var SKIP = 'script,style,.material-symbols-rounded,.dv-radar-lbl,.dv-radar-grid,svg';

  function translateNode(n) {
    if (n.nodeType === 3) {
      var raw = n.__cbRaw;
      if (raw === undefined) { raw = n.nodeValue; n.__cbRaw = raw; }
      var next = lang === 'en' ? toEn(raw) : raw;
      if (n.nodeValue !== next) n.nodeValue = next;
      return;
    }
    if (n.nodeType !== 1 || !n.getAttribute) return;
    if (n.matches && n.matches(SKIP)) return;
    ATTRS.forEach(function (a) {
      var v = n.getAttribute(a);
      if (v == null) return;
      var key = 'data-cb-raw-' + a;
      var raw = n.__cbAttrs && n.__cbAttrs[a];
      if (raw === undefined) {
        raw = v;
        if (!n.__cbAttrs) n.__cbAttrs = {};
        n.__cbAttrs[a] = raw;
        n.setAttribute(key, '1');
      }
      var next = lang === 'en' ? toEn(raw) : raw;
      if (v !== next) n.setAttribute(a, next);
    });
    for (var c = n.firstChild; c; c = c.nextSibling) translateNode(c);
  }

  var applying = false;
  function applyAll() {
    if (applying) return;
    applying = true;
    try { translateNode(document.body); } finally { applying = false; }
  }

  function setLang(next) {
    lang = next === 'en' ? 'en' : 'zh';
    try { localStorage.setItem('castboard.lang', lang); } catch (e) {}
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    applyAll();
    try { window.dispatchEvent(new CustomEvent('castboard:langchange', { detail: { lang: lang } })); } catch (e) {}
  }

  window.CastboardI18n = {
    t: function (key) { var v = L[key]; return v ? v[lang === 'en' ? 1 : 0] : key; },
    tr: tr,
    get: function () { return lang; },
    set: setLang,
    apply: applyAll
  };

  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';

  // 首次翻译 + 后续动态节点
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  function start() {
    applyAll();
    var pending = false;
    new MutationObserver(function () {
      if (pending || applying) return;
      pending = true;
      requestAnimationFrame(function () { pending = false; applyAll(); });
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ATTRS });
  }
})();
