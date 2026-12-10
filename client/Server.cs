using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Castboard.Client
{
    /// <summary>
    /// 本地后端：HTTP（静态托管 + Castboard 事件 API + 地图代理）、事件存储、
    /// UDP 局域网发现、gossip。由 Program.Main 随客户端一起启动。
    /// 注意：监听 http://+:PORT/ 需要 netsh urlacl 授权（见 build.ps1）。
    /// </summary>
    public class Server
    {
        private readonly int _port, _udpPort;
        private readonly string _group, _name, _service = "tornier-mirror";
        private readonly object _lock = new object();
        private readonly List<Event> _events = new List<Event>();
        private readonly HashSet<string> _seen = new HashSet<string>();
        private readonly Dictionary<string, Peer> _peers = new Dictionary<string, Peer>();
        private readonly string _nodeId = "n-" + Guid.NewGuid().ToString("N").Substring(0, 16);
        private long _seq;
        private string _lastUid;
        private HttpListener _listener;
        private volatile bool _running;

        public Server(int port, int udpPort, string group, string name)
        {
            _port = port; _udpPort = udpPort; _group = group; _name = name;
        }

        public string NodeId { get { return _nodeId; } }
        public string Group { get { return _group; } }

        public void Start()
        {
            _lastUid = _nodeId;
            StartUdp();
            _listener = new HttpListener();
            try
            {
                _listener.Prefixes.Add("http://+:" + _port + "/");
                _listener.Start();
            }
            catch
            {
                // 未做 urlacl 授权时退回到仅本机（CEF 仍能加载，局域网访问受限）
                _listener = new HttpListener();
                _listener.Prefixes.Add("http://127.0.0.1:" + _port + "/");
                _listener.Start();
            }
            _running = true;
            while (_running)
            {
                HttpListenerContext ctx;
                try { ctx = _listener.GetContext(); }
                catch (HttpListenerException) { break; }   // Stop() 关闭监听，正常退出
                catch (ObjectDisposedException) { break; }
                ThreadPool.QueueUserWorkItem(_ => Handle(ctx));
            }
        }

        public void Stop() { _running = false; try { _listener.Stop(); } catch { } }

        public void Publish(string kind, JObject payload)
        {
            var e = new Event
            {
                kind = kind, uid = _lastUid, payload = payload ?? new JObject(),
                ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds(), group = _group, service = _service, origin = _nodeId
            };
            payload["_op"] = _nodeId + ":" + Interlocked.Increment(ref _seq) + ":" + e.ts;
            Merge(e, true);
        }

        // ---------- 事件去重合并 ----------
        private string OpKey(Event e)
        {
            var op = e.payload.Value<string>("_op");
            if (!string.IsNullOrEmpty(op)) return "op:" + op;
            return "raw:" + e.origin + ":" + e.kind + ":" + e.ts;
        }

        private void Merge(Event e, bool gossip)
        {
            lock (_lock)
            {
                var key = OpKey(e);
                if (_seen.Contains(key)) return;
                _seen.Add(key);
                e.id = ++_seq;
                _events.Add(e);
                if (!string.IsNullOrEmpty(e.uid)) _lastUid = e.uid;
                if (_events.Count > 5000) _events.RemoveRange(0, _events.Count - 4000);
            }
            if (gossip) Gossip(e);
        }

        private void Gossip(Event e)
        {
            Peer[] ps;
            lock (_lock) ps = _peers.Values.ToArray();
            foreach (var p in ps)
            {
                try { PostJson(p.url + "/castboard/event", e); } catch { }
            }
        }

        // ---------- HTTP ----------
        private void Handle(HttpListenerContext ctx)
        {
            var res = ctx.Response;
            AddCors(res);
            if (ctx.Request.HttpMethod == "OPTIONS") { res.StatusCode = 204; res.Close(); return; }

            var path = ctx.Request.Url.AbsolutePath;
            try
            {
                if (path == "/api/health")
                { Json(res, new { ok = true, nodeId = _nodeId, ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds() }); return; }

                if (path == "/castboard/who")
                { Json(res, new { uid = _lastUid, nodeId = _nodeId, group = _group, service = _service, name = _name, version = 3, ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds() }); return; }

                if (path == "/castboard/state")
                { State(res, ctx); return; }
                if (path == "/castboard/all")
                { All(res); return; }
                if (path == "/castboard/event" && ctx.Request.HttpMethod == "POST")
                { EventPost(res, ctx); return; }
                if (path == "/castboard/peers")
                { Peers(res, ctx); return; }

                if (path == "/api/map/providers") { MapProviders(res); return; }
                if (path == "/api/map/config")
                {
                    if (!IsLoopback(ctx.Request.RemoteEndPoint)) { res.StatusCode = 403; Json(res, new { error = "Key 配置只允许本机访问" }); return; }
                    MapConfig(res, ctx); return;
                }
                if (path == "/api/route") { Route(res, ctx); return; }

                if (path.StartsWith("/api/layouts")) { LayoutsApi(res, ctx); return; }

                Static(res, ctx); // 静态文件
            }
            catch (Exception ex)
            {
                try { res.StatusCode = 500; Json(res, new { error = ex.Message }); } catch { }
                try { res.Close(); } catch { }
            }
        }

        private void State(HttpListenerResponse res, HttpListenerContext ctx)
        {
            long since = 0; long.TryParse(ctx.Request.QueryString["since"], out since);
            var grp = ctx.Request.QueryString["group"] ?? _group;
            lock (_lock)
            {
                var rows = _events.Where(e => e.id > since && (string.IsNullOrEmpty(e.group) || e.group == grp)).ToList();
                var events = rows.Take(200).Select(e => new { id = e.id, kind = e.kind, uid = e.uid, payload = e.payload, ts = e.ts }).ToList();
                var next = events.Count > 0 ? events[events.Count - 1].id : since;
                Json(res, new { events, next, hasMore = rows.Count > 200 });
            }
        }

        private void All(HttpListenerResponse res)
        {
            lock (_lock) { Json(res, new { events = _events.Skip(Math.Max(0, _events.Count - 2000)), nodeId = _nodeId }); }
        }

        private void EventPost(HttpListenerResponse res, HttpListenerContext ctx)
        {
            var b = ReadBody(ctx);
            var kind = b.Value<string>("kind") ?? "event";
            var e = new Event
            {
                kind = kind.Substring(0, Math.Min(kind.Length, 40)),
                uid = (b.Value<string>("uid") ?? "").Substring(0, Math.Min((b.Value<string>("uid") ?? "").Length, 64)),
                payload = b["payload"] as JObject ?? new JObject(),
                ts = b.Value<long?>("ts") ?? DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                group = _group, service = _service,
                origin = b.Value<string>("origin") ?? _nodeId,
                originId = b.Value<long?>("originId") ?? 0
            };
            var key = OpKey(e);
            bool fresh;
            lock (_lock) { fresh = !_seen.Contains(key); }
            if (fresh) Merge(e, true);
            Json(res, new { ok = true, id = e.id, duplicate = !fresh });
        }

        private void Peers(HttpListenerResponse res, HttpListenerContext ctx)
        {
            if (ctx.Request.HttpMethod == "GET")
            {
                lock (_lock) { Json(res, new { peers = _peers.Values.ToArray(), self = new { nodeId = _nodeId, group = _group } }); }
                return;
            }
            var b = ReadBody(ctx);
            var url = NormalizeUrl(b.Value<string>("url"));
            if (ctx.Request.HttpMethod == "DELETE")
            {
                lock (_lock) { if (url != null) _peers.Remove(url); }
                Json(res, new { ok = true }); return;
            }
            if (url == null) { Json(res, new { ok = false }); return; }
            lock (_lock)
            {
                _peers[url] = new Peer { url = url, source = b.Value<string>("source") ?? "manual", lastSeen = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
            }
            Json(res, new { ok = true });
        }

        // ---------- 地图 ----------
        private static readonly object[] Providers = {
            new { id = "amap", name = "高德地图", crs = "GCJ-02", needKey = true },
            new { id = "baidu", name = "百度地图", crs = "BD-09", needKey = true },
            new { id = "tencent", name = "腾讯位置服务", crs = "GCJ-02", needKey = true },
            new { id = "osrm", name = "OSM / OSRM", crs = "WGS-84", needKey = false }
        };
        private MapConfig _mapConfig = new MapConfig
        {
            order = new[] { "amap", "baidu", "tencent", "osrm" },
            enabled = new Dictionary<string, bool> { { "amap", true }, { "baidu", false }, { "tencent", false }, { "osrm", true } },
            keys = new Dictionary<string, string>(), hosts = new Dictionary<string, string>()
        };

        private void MapProviders(HttpListenerResponse res) { Json(res, new { providers = Providers }); }
        private void MapConfig(HttpListenerResponse res, HttpListenerContext ctx)
        {
            if (ctx.Request.HttpMethod == "GET") { Json(res, _mapConfig); return; }
            var b = ReadBody(ctx);
            var cfg = b.ToObject<MapConfig>();
            if (cfg != null && cfg.order != null && cfg.order.Length > 0) _mapConfig = cfg;
            Json(res, new { ok = true, config = _mapConfig });
        }

        private void Route(HttpListenerResponse res, HttpListenerContext ctx)
        {
            var q = ctx.Request.QueryString;
            var from = ParseCoord(q["from"]); var to = ParseCoord(q["to"]);
            var attempts = new List<object>();
            var order = _mapConfig.order.Where(id => _mapConfig.enabled.ContainsKey(id) && _mapConfig.enabled[id]).ToList();
            foreach (var id in order)
            {
                try
                {
                    if (id == "osrm")
                    {
                        var host = _mapConfig.hosts.ContainsKey("osrm") && !string.IsNullOrEmpty(_mapConfig.hosts["osrm"])
                            ? _mapConfig.hosts["osrm"] : "https://router.project-osrm.org";
                        var u = host + "/route/v1/driving/" + from.lng.ToString("0.000000") + "," + from.lat.ToString("0.000000") + ";" +
                            to.lng.ToString("0.000000") + "," + to.lat.ToString("0.000000") + "?overview=full&geometries=geojson";
                        var r = GetJson(u);
                        var routes = r["routes"] as JArray;
                        if (r.Value<string>("code") == "Ok" && routes != null && routes.Count > 0)
                        {
                            var g = routes[0]["geometry"]["coordinates"] as JArray;
                            var pts = g.Select(c => new[] { (double)c[0], (double)c[1] }).ToList();
                            attempts.Add(new { provider = "osrm", ok = true });
                            Json(res, new { provider = "osrm", crs = "WGS-84", pointsWgs84 = pts,
                                distance = (double)routes[0]["distance"], duration = (double)routes[0]["duration"], attempts });
                            return;
                        }
                    }
                    attempts.Add(new { provider = id, ok = false, error = "未实现或无 Key" });
                }
                catch (Exception ex) { attempts.Add(new { provider = id, ok = false, error = ex.Message }); }
            }
            res.StatusCode = 502; Json(res, new { error = "所有地图服务均失败", attempts });
        }

        // ---------- Layout 文件（存程序目录 layouts/，与设备无关） ----------
        private string LayoutsDir
        {
            get
            {
                var dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "layouts");
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                return dir;
            }
        }
        private void LayoutsApi(HttpListenerResponse res, HttpListenerContext ctx)
        {
            // 只允许本机访问（文件是用户本地资产）
            if (!IsLoopback(ctx.Request.RemoteEndPoint)) { res.StatusCode = 403; Json(res, new { error = "layouts 只允许本机访问" }); return; }

            var rel = ctx.Request.Url.AbsolutePath.Substring("/api/layouts".Length).Trim('/');
            if (ctx.Request.HttpMethod == "GET" && rel == "")
            {
                var files = Directory.GetFiles(LayoutsDir, "*.json")
                    .Select(f => new FileInfo(f))
                    .OrderByDescending(f => f.LastWriteTimeUtc)
                    .Select(f => new { name = f.Name, size = f.Length, mtime = new DateTimeOffset(f.LastWriteTimeUtc).ToUnixTimeMilliseconds() })
                    .ToList();
                Json(res, new { dir = LayoutsDir, files });
                return;
            }
            if (rel == "" || rel.IndexOf("..") >= 0 || rel.IndexOf('/') >= 0 || rel.IndexOf('\\') >= 0) { res.StatusCode = 400; Json(res, new { error = "非法文件名" }); return; }
            var name = rel.EndsWith(".json") ? rel : rel + ".json";
            var path = Path.Combine(LayoutsDir, name);

            if (ctx.Request.HttpMethod == "GET")
            {
                if (!File.Exists(path)) { res.StatusCode = 404; Json(res, new { error = "not found" }); return; }
                var bytes = File.ReadAllBytes(path);
                res.ContentType = "application/json; charset=utf-8";
                res.ContentLength64 = bytes.Length;
                res.OutputStream.Write(bytes, 0, bytes.Length);
                res.Close(); return;
            }
            if (ctx.Request.HttpMethod == "PUT" || ctx.Request.HttpMethod == "POST")
            {
                var body = ReadBody(ctx);
                var json = body.ToString(Formatting.Indented);
                File.WriteAllText(path, json, new UTF8Encoding(false));
                Json(res, new { ok = true, name });
                return;
            }
            if (ctx.Request.HttpMethod == "DELETE")
            {
                if (File.Exists(path)) File.Delete(path);
                Json(res, new { ok = true });
                return;
            }
            res.StatusCode = 405; Json(res, new { error = "method" });
        }

        // ---------- 静态文件 ----------
        private void Static(HttpListenerResponse res, HttpListenerContext ctx)
        {
            var rel = (ctx.Request.Url.AbsolutePath.TrimStart('/') == "" ? "index.html" : ctx.Request.Url.AbsolutePath.TrimStart('/'));
            var file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "web", rel.Replace('/', Path.DirectorySeparatorChar));
            if (!File.Exists(file)) { res.StatusCode = 404; res.Close(); return; }
            var bytes = File.ReadAllBytes(file);
            res.ContentType = MimeOf(file);
            // CEF 有持久磁盘缓存（%TEMP%\Castboard\cef-cache）：禁止复用旧脚本/样式，重新编译后立即生效
            res.Headers["Cache-Control"] = "no-cache, no-store, must-revalidate";
            res.ContentLength64 = bytes.Length;
            res.OutputStream.Write(bytes, 0, bytes.Length);
            res.Close();
        }

        private static string MimeOf(string file)
        {
            switch (Path.GetExtension(file).ToLower())
            {
                case ".html": return "text/html; charset=utf-8";
                case ".js": case ".mjs": return "text/javascript; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".svg": return "image/svg+xml";
                case ".png": return "image/png"; case ".jpg": return "image/jpeg"; case ".woff2": return "font/woff2";
                default: return "application/octet-stream";
            }
        }

        // ---------- UDP 发现 ----------
        private void StartUdp()
        {
            new Thread(() =>
            {
                try
                {
                    var c = new UdpClient(new IPEndPoint(IPAddress.Any, _udpPort));
                    c.EnableBroadcast = true;
                    var beacon = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(new { nodeId = _nodeId, group = _group, name = _name, port = _port, service = _service }));
                    var send = new Thread(() =>
                    {
                        while (_running)
                        {
                            try { c.Send(beacon, beacon.Length, new IPEndPoint(IPAddress.Broadcast, _udpPort)); } catch { }
                            Thread.Sleep(3000);
                        }
                    });
                    send.IsBackground = true; send.Start();
                    while (_running)
                    {
                        var ep = new IPEndPoint(IPAddress.Any, 0);
                        var data = c.Receive(ref ep);
                        var b = JObject.Parse(Encoding.UTF8.GetString(data));
                        if (b.Value<string>("nodeId") == _nodeId || b.Value<string>("group") != _group) continue;
                        var url = "http://" + ep.Address + ":" + b.Value<int?>("port");
                        lock (_lock) _peers[url] = new Peer { url = url, source = "udp", lastSeen = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
                    }
                }
                catch { }
            }) { IsBackground = true }.Start();
        }

        // ---------- 工具 ----------
        private static void AddCors(HttpListenerResponse res)
        {
            res.Headers["Access-Control-Allow-Origin"] = "*";
            res.Headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS";
            res.Headers["Access-Control-Allow-Headers"] = "Content-Type";
        }
        private static void Json(HttpListenerResponse res, object o)
        {
            var b = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(o));
            res.ContentType = "application/json; charset=utf-8";
            res.ContentLength64 = b.Length;
            res.OutputStream.Write(b, 0, b.Length);
            res.Close();
        }
        private static JObject ReadBody(HttpListenerContext ctx)
        {
            using (var r = new StreamReader(ctx.Request.InputStream, Encoding.UTF8))
            {
                var s = r.ReadToEnd();
                try { return string.IsNullOrEmpty(s) ? new JObject() : JObject.Parse(s); }
                catch { return new JObject(); }
            }
        }
        private static string NormalizeUrl(string u)
        {
            if (string.IsNullOrWhiteSpace(u)) return null;
            u = u.Trim().TrimEnd('/');
            if (!u.StartsWith("http://") && !u.StartsWith("https://")) u = "http://" + u;
            Uri uri; return Uri.TryCreate(u, UriKind.Absolute, out uri) ? uri.GetLeftPart(UriPartial.Authority) : null;
        }
        private static bool IsLoopback(IPEndPoint ep)
        { return ep != null && IPAddress.IsLoopback(ep.Address); }
        private static (double lng, double lat) ParseCoord(string s)
        {
            var p = (s ?? "").Split(',');
            if (p.Length != 2) throw new Exception("坐标格式应为 经度,纬度");
            return (double.Parse(p[0].Trim()), double.Parse(p[1].Trim()));
        }
        private JObject GetJson(string url)
        {
            using (var wc = new WebClient()) { return JObject.Parse(wc.DownloadString(url)); }
        }
        private void PostJson(string url, Event e)
        {
            using (var wc = new WebClient())
            {
                wc.Headers[HttpRequestHeader.ContentType] = "application/json";
                wc.UploadString(url, JsonConvert.SerializeObject(e));
            }
        }
    }

    public class Event
    {
        public long id, originId, ts;
        public string kind, uid, group, service, origin;
        public JObject payload;
    }
    public class Peer { public string url, nodeId, name, group, source; public long lastSeen; }
    public class MapConfig
    {
        public string[] order;
        public Dictionary<string, bool> enabled;
        public Dictionary<string, string> keys;
        public Dictionary<string, string> hosts;
    }
}
