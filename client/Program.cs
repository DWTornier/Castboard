using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using CefSharp;
using CefSharp.WinForms;

namespace Castboard.Client
{
    internal static class Win32
    {
        [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);
        private const int VK_LBUTTON = 0x01;
        public static bool LeftButtonDown() { return (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0; }
    }

    // 无边框窗口拖动。
    // CEF 在它自己的 UI 线程里持有鼠标捕获，WinForms 线程上的 ReleaseCapture + WM_NCLBUTTONDOWN 拿不走，
    // 所以改为：记下按下时的光标屏幕坐标与窗口位置，用定时器跟随全局光标移动窗口，左键松开即结束。
    public sealed class WindowMover
    {
        private readonly Form _form;
        private readonly System.Windows.Forms.Timer _timer = new System.Windows.Forms.Timer { Interval = 10 };
        private Point _cursor0, _form0;

        public WindowMover(Form form) { _form = form; _timer.Tick += Tick; }

        public void Begin()
        {
            _cursor0 = Cursor.Position;
            _form0 = _form.Location;
            _timer.Start();
        }

        private void Tick(object sender, EventArgs e)
        {
            if (!Win32.LeftButtonDown()) { _timer.Stop(); return; }
            var c = Cursor.Position;
            _form.Location = new Point(_form0.X + c.X - _cursor0.X, _form0.Y + c.Y - _cursor0.Y);
        }
    }

    // 暴露给网页的宿主桥（异步绑定，JS 侧拿到的是 Promise）。
    // 绑定方法跑在 CefSharp 的工作线程，所有窗口操作都必须切回 WinForms UI 线程。
    public class NativeBridge
    {
        private readonly MainForm _main;
        private readonly MirrorForm _mirror;
        private readonly WindowMover _mover;
        private Rectangle _savedBounds;
        private bool _maximized;

        public NativeBridge(MainForm main, MirrorForm mirror)
        {
            _main = main; _mirror = mirror;
            _mover = new WindowMover(main);
        }

        private void Ui(Action a) { if (!_main.IsDisposed) _main.BeginInvoke(a); }

        // 镜子模式：独立的全屏镜子窗口（和「最大化」无关）
        public void enterFullscreen() { Ui(() => _mirror.ShowMirror()); }
        public void exitFullscreen() { Ui(() => _mirror.Hide()); }

        public void close() { Ui(() => _main.Close()); }
        public void minimize() { Ui(() => _main.WindowState = FormWindowState.Minimized); }

        // 最大化：只把主界面窗口拉到工作区（避开任务栏）
        public void toggleMaximize() { Ui(ToggleMaximizeCore); }

        private void ToggleMaximizeCore()
        {
            if (_maximized)
            {
                _main.Bounds = _savedBounds;
                _maximized = false;
            }
            else
            {
                _savedBounds = _main.Bounds;
                _main.Bounds = Screen.FromControl(_main).WorkingArea;
                _maximized = true;
            }
            NotifyMaximized();
        }

        public void beginDrag()
        {
            Ui(() =>
            {
                if (_maximized)
                {
                    // 最大化状态下拖动：先还原到原尺寸，并让光标保持在标题栏的相对位置
                    var c = Cursor.Position;
                    double fx = (c.X - _main.Left) / (double)Math.Max(1, _main.Width);
                    int w = _savedBounds.Width, h = _savedBounds.Height;
                    _main.Bounds = new Rectangle(c.X - (int)(w * fx), _main.Top, w, h);
                    _maximized = false;
                    NotifyMaximized();
                }
                _mover.Begin();
            });
        }

        private void NotifyMaximized()
        {
            _main.Browser.ExecuteScriptAsync(
                "window.CastboardWindowState && window.CastboardWindowState(" + (_maximized ? "true" : "false") + ");");
        }
    }

    internal static class AppIcon
    {
        private static Icon _icon;
        public static Icon Get()
        {
            if (_icon != null) return _icon;
            try
            {
                var p = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "castboard.ico");
                _icon = File.Exists(p) ? new Icon(p) : null;
            }
            catch { _icon = null; }
            return _icon;
        }
    }

    // 主界面窗口：无边框、中等大小，加载主界面（设备 + 制作器）
    public class MainForm : Form
    {
        public ChromiumWebBrowser Browser { get; private set; }
        public MainForm()
        {
            Text = "Castboard";
            FormBorderStyle = FormBorderStyle.None;
            BackColor = Color.FromArgb(54, 52, 57);
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1180, 800);
            Icon = AppIcon.Get();          // 任务栏 / Alt-Tab 图标
            Browser = new ChromiumWebBrowser("http://127.0.0.1:8787/") { Dock = DockStyle.Fill };
            Controls.Add(Browser);
        }
    }

    // 镜子窗口：无边框、全屏，只渲染 DIY 的 Layout
    public class MirrorForm : Form
    {
        public ChromiumWebBrowser Browser { get; private set; }
        public MirrorForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            BackColor = Color.Black;
            StartPosition = FormStartPosition.Manual;
            Bounds = Screen.PrimaryScreen.Bounds;
            TopMost = true;
            ShowInTaskbar = false;
            Icon = AppIcon.Get();
            KeyPreview = true;
            KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape) Hide(); };
            Browser = new ChromiumWebBrowser("http://127.0.0.1:8787/?mirror=1") { Dock = DockStyle.Fill };
            Controls.Add(Browser);
        }
        public void ShowMirror()
        {
            Bounds = Screen.PrimaryScreen.Bounds;
            Show();
            Activate();
            Browser.Focus();
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            var cache = Path.Combine(Path.GetTempPath(), "Castboard", "cef-cache");
            Directory.CreateDirectory(cache);
            var settings = new CefSettings { CachePath = cache, Locale = "zh-CN", LogSeverity = LogSeverity.Warning };
            // 调试用：设置环境变量 CASTBOARD_DEBUG_PORT=9222 可开启 DevTools 远程调试
            int dbg;
            if (int.TryParse(Environment.GetEnvironmentVariable("CASTBOARD_DEBUG_PORT"), out dbg) && dbg > 0)
                settings.RemoteDebuggingPort = dbg;
            Cef.Initialize(settings);

            var server = new Server(8787, 8788, "home:default", "Castboard");
            new Thread(() => server.Start()) { IsBackground = true }.Start();
            new Thread(() => new Radar().Start(server)) { IsBackground = true }.Start();

            var main = new MainForm();
            var mirror = new MirrorForm();
            var bridge = new NativeBridge(main, mirror);

            // CefSharp 109 默认不把注册对象挂到 window 上：开启 Legacy 绑定，页面脚本执行前
            // window.CastboardNative 就已存在（前端另有 CefSharp.BindObjectAsync 兜底）。
            foreach (var b in new[] { main.Browser, mirror.Browser })
            {
                b.JavascriptObjectRepository.Settings.LegacyBindingEnabled = true;
                b.JavascriptObjectRepository.Register("CastboardNative", bridge, isAsync: true, options: BindingOptions.DefaultBinder);
            }

            main.FormClosed += (s, e) => Application.Exit();

            Application.Run(main);
            server.Stop();
            Cef.Shutdown();
        }
    }
}
