package main

/* 地图服务商配置 + 路线代理
   - key 只存本机 data/map-config.json，不进事件流
   - /api/route 按用户拖拽出来的顺序逐个尝试，失败自动降级到下一家
   - 各家坐标系统一转成 WGS84 再交给前端线框渲染器
   - 成功结果缓存 10 分钟，断网时仍可回显上次路线
*/

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

type MapProvider struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Color   string `json:"color"`
	Icon    string `json:"icon"`
	CRS     string `json:"crs"`
	NeedKey bool   `json:"needKey"`
	KeyHint string `json:"keyHint"`
	Note    string `json:"note"`
}

var mapProviders = []MapProvider{
	{ID: "amap", Name: "高德地图", Color: "#00A6E9", Icon: "amap", CRS: "GCJ-02", NeedKey: true,
		KeyHint: "高德开放平台 Web 服务 Key", Note: "status=1 成功；polyline 为 经度,纬度;..."},
	{ID: "baidu", Name: "百度地图", Color: "#3B4FE0", Icon: "baidu", CRS: "BD-09", NeedKey: true,
		KeyHint: "百度地图开放平台 AK", Note: "入参 纬度,经度；BD-09 需转换"},
	{ID: "tencent", Name: "腾讯位置服务", Color: "#07C160", Icon: "tencent", CRS: "GCJ-02", NeedKey: true,
		KeyHint: "腾讯位置服务 Key", Note: "入参 纬度,经度；polyline 差值编码"},
	{ID: "osrm", Name: "OSM / OSRM", Color: "#7EB43B", Icon: "osrm", CRS: "WGS-84", NeedKey: false,
		KeyHint: "可留空；可填自定义 OSRM 服务地址", Note: "公开 demo 服务有频率限制，生产请自建"},
}

type MapConfig struct {
	Order   []string          `json:"order"`
	Enabled map[string]bool   `json:"enabled"`
	Keys    map[string]string `json:"keys"`
	Hosts   map[string]string `json:"hosts"`
	Updated int64             `json:"updated"`
}

type RouteResult struct {
	Provider string      `json:"provider"`
	CRS      string      `json:"crs"`
	Points   [][2]float64 `json:"points"`
	WGS84    [][2]float64 `json:"pointsWgs84"`
	Distance float64     `json:"distance"`
	Duration float64     `json:"duration"`
	Attempts []Attempt   `json:"attempts"`
	Cached   bool        `json:"cached"`
}

type Attempt struct {
	Provider string `json:"provider"`
	OK       bool   `json:"ok"`
	Error    string `json:"error,omitempty"`
}

type CachedRoute struct {
	TS     int64       `json:"ts"`
	Result RouteResult `json:"result"`
}

type MapManager struct {
	node    *Node
	mu      sync.Mutex
	cfg     MapConfig
	cache   map[string]CachedRoute
	cfgPath string
	cachePath string
}

func defaultMapConfig() MapConfig {
	return MapConfig{
		Order:   []string{"amap", "baidu", "tencent", "osrm"},
		Enabled: map[string]bool{"amap": true, "baidu": false, "tencent": false, "osrm": true},
		Keys:    map[string]string{},
		Hosts:   map[string]string{},
	}
}

func NewMapManager(n *Node) *MapManager {
	m := &MapManager{
		node: n, cfg: defaultMapConfig(), cache: map[string]CachedRoute{},
		cfgPath:   filepath.Join(n.dataDir, "map-config.json"),
		cachePath: filepath.Join(n.dataDir, "route-cache.json"),
	}
	var c MapConfig
	if err := readJSON(m.cfgPath, &c); err == nil {
		if len(c.Order) > 0 {
			m.cfg.Order = c.Order
		}
		if c.Enabled != nil {
			m.cfg.Enabled = c.Enabled
		}
		if c.Keys != nil {
			m.cfg.Keys = c.Keys
		}
		if c.Hosts != nil {
			m.cfg.Hosts = c.Hosts
		}
		m.cfg.Updated = c.Updated
	}
	var cc map[string]CachedRoute
	if err := readJSON(m.cachePath, &cc); err == nil {
		m.cache = cc
	}
	return m
}

func (m *MapManager) config() MapConfig {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cfg
}

func (m *MapManager) providers() []MapProvider { return mapProviders }

func (m *MapManager) publicConfig() map[string]interface{} {
	c := m.config()
	return map[string]interface{}{
		"providers": mapProviders, "order": c.Order, "enabled": c.Enabled,
		"keys": c.Keys, "hosts": c.Hosts, "updated": c.Updated,
	}
}

func (m *MapManager) saveConfig(c MapConfig) error {
	if len(c.Order) == 0 {
		c.Order = defaultMapConfig().Order
	}
	if c.Enabled == nil {
		c.Enabled = map[string]bool{}
	}
	if c.Keys == nil {
		c.Keys = map[string]string{}
	}
	if c.Hosts == nil {
		c.Hosts = map[string]string{}
	}
	// 丢弃未知 id，补齐新增 id
	valid := map[string]bool{}
	for _, p := range mapProviders {
		valid[p.ID] = true
	}
	order := []string{}
	for _, id := range c.Order {
		if valid[id] {
			order = append(order, id)
		}
	}
	for _, p := range mapProviders {
		found := false
		for _, id := range order {
			if id == p.ID {
				found = true
				break
			}
		}
		if !found {
			order = append(order, p.ID)
		}
	}
	c.Order = order
	c.Updated = nowSec()
	m.mu.Lock()
	m.cfg = c
	m.mu.Unlock()
	return writeJSON(m.cfgPath, c)
}

func providerByID(id string) (MapProvider, bool) {
	for _, p := range mapProviders {
		if p.ID == id {
			return p, true
		}
	}
	return MapProvider{}, false
}

func (m *MapManager) activeOrder() []string {
	c := m.config()
	out := []string{}
	for _, id := range c.Order {
		if !c.Enabled[id] {
			continue
		}
		p, ok := providerByID(id)
		if !ok {
			continue
		}
		if p.NeedKey && strings.TrimSpace(c.Keys[id]) == "" {
			continue // 没填 key 的不参与，直接顺延到下一个备选
		}
		out = append(out, id)
	}
	return out
}

func parseCoord(s string) ([2]float64, error) {
	parts := strings.Split(s, ",")
	if len(parts) != 2 {
		return [2]float64{}, fmt.Errorf("坐标格式应为 经度,纬度")
	}
	lng, e1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
	lat, e2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	if e1 != nil || e2 != nil {
		return [2]float64{}, fmt.Errorf("坐标不是数字")
	}
	return [2]float64{lng, lat}, nil
}

func parsePolyline(s string) [][2]float64 {
	out := [][2]float64{}
	for _, seg := range strings.Split(s, ";") {
		p, err := parseCoord(seg)
		if err == nil {
			out = append(out, p)
		}
	}
	return out
}

func httpGetJSON(client *http.Client, rawURL string, dst interface{}) error {
	req, err := http.NewRequest("GET", rawURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Castboard/1.0")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("HTTP %d %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return json.NewDecoder(resp.Body).Decode(dst)
}

/* ---------- 各家路线规划 ---------- */

type rawRoute struct {
	points   [][2]float64
	distance float64
	duration float64
}

func (m *MapManager) fetchAmap(c MapConfig, from, to [2]float64, mode string) (rawRoute, error) {
	q := url.Values{}
	q.Set("key", c.Keys["amap"])
	q.Set("origin", fmt.Sprintf("%.6f,%.6f", from[0], from[1]))
	q.Set("destination", fmt.Sprintf("%.6f,%.6f", to[0], to[1]))
	q.Set("extensions", "base")
	q.Set("output", "json")
	// hosts 可指向自建代理，方便离线联调与企业内网部署
	base := strings.TrimRight(strings.TrimSpace(c.Hosts["amap"]), "/")
	if base == "" {
		base = "https://restapi.amap.com/v3/direction"
	}
	endpoint := base + "/driving"
	if mode == "walking" {
		endpoint = base + "/walking"
	} else if mode == "transit" {
		endpoint = base + "/transit/integrated"
	}
	var r struct {
		Status string `json:"status"`
		Info   string `json:"info"`
		Route  struct {
			Paths []struct {
				Distance string `json:"distance"`
				Duration string `json:"duration"`
				Steps    []struct {
					Polyline string `json:"polyline"`
				} `json:"steps"`
			} `json:"paths"`
		} `json:"route"`
	}
	if err := httpGetJSON(m.node.client, endpoint+"?"+q.Encode(), &r); err != nil {
		return rawRoute{}, err
	}
	if r.Status != "1" || len(r.Route.Paths) == 0 {
		return rawRoute{}, fmt.Errorf("%s", r.Info)
	}
	p := r.Route.Paths[0]
	out := rawRoute{}
	for _, s := range p.Steps {
		out.points = append(out.points, parsePolyline(s.Polyline)...)
	}
	out.distance, _ = strconv.ParseFloat(p.Distance, 64)
	out.duration, _ = strconv.ParseFloat(p.Duration, 64)
	if len(out.points) < 2 {
		return rawRoute{}, fmt.Errorf("无有效路径点")
	}
	return out, nil
}

func (m *MapManager) fetchBaidu(c MapConfig, from, to [2]float64, mode string) (rawRoute, error) {
	q := url.Values{}
	q.Set("ak", c.Keys["baidu"])
	// 百度入参是 纬度,经度
	q.Set("origin", fmt.Sprintf("%.6f,%.6f", from[1], from[0]))
	q.Set("destination", fmt.Sprintf("%.6f,%.6f", to[1], to[0]))
	q.Set("coord_type", "wgs84")
	q.Set("ret_coordtype", "gcj02")
	q.Set("output", "json")
	q.Set("tactics", "12")
	var r struct {
		Status int    `json:"status"`
		Msg    string `json:"message"`
		Result struct {
			Routes []struct {
				Distance float64 `json:"distance"`
				Duration float64 `json:"duration"`
				Steps    []struct {
					Path string `json:"path"`
				} `json:"steps"`
			} `json:"routes"`
		} `json:"result"`
	}
	base := strings.TrimRight(strings.TrimSpace(c.Hosts["baidu"]), "/")
	if base == "" {
		base = "https://api.map.baidu.com/direction/v2"
	}
	if err := httpGetJSON(m.node.client, base+"/driving?"+q.Encode(), &r); err != nil {
		return rawRoute{}, err
	}
	if r.Status != 0 || len(r.Result.Routes) == 0 {
		return rawRoute{}, fmt.Errorf("status=%d %s", r.Status, r.Msg)
	}
	p := r.Result.Routes[0]
	out := rawRoute{distance: p.Distance, duration: p.Duration}
	for _, s := range p.Steps {
		out.points = append(out.points, parsePolyline(s.Path)...)
	}
	if len(out.points) < 2 {
		return rawRoute{}, fmt.Errorf("无有效路径点")
	}
	return out, nil
}

func (m *MapManager) fetchTencent(c MapConfig, from, to [2]float64, mode string) (rawRoute, error) {
	q := url.Values{}
	q.Set("key", c.Keys["tencent"])
	q.Set("from", fmt.Sprintf("%.6f,%.6f", from[1], from[0]))
	q.Set("to", fmt.Sprintf("%.6f,%.6f", to[1], to[0]))
	q.Set("policy", "LEAST_TIME")
	var r struct {
		Status int    `json:"status"`
		Msg    string `json:"message"`
		Result struct {
			Routes []struct {
				Distance float64   `json:"distance"`
				Duration float64   `json:"duration"`
				Polyline []float64 `json:"polyline"`
			} `json:"routes"`
		} `json:"result"`
	}
	base := strings.TrimRight(strings.TrimSpace(c.Hosts["tencent"]), "/")
	if base == "" {
		base = "https://apis.map.qq.com/ws/direction/v1"
	}
	if err := httpGetJSON(m.node.client, base+"/driving/?"+q.Encode(), &r); err != nil {
		return rawRoute{}, err
	}
	if r.Status != 0 || len(r.Result.Routes) == 0 {
		return rawRoute{}, fmt.Errorf("status=%d %s", r.Status, r.Msg)
	}
	p := r.Result.Routes[0]
	// 腾讯 polyline：前两个是首点绝对坐标，之后成对是相对上一点的偏移（1e-6 度）
	pts := [][2]float64{}
	if len(p.Polyline) >= 4 && len(p.Polyline)%2 == 0 {
		lat, lng := p.Polyline[0], p.Polyline[1]
		pts = append(pts, [2]float64{lng, lat})
		for i := 2; i+1 < len(p.Polyline); i += 2 {
			lat += p.Polyline[i] / 1e6
			lng += p.Polyline[i+1] / 1e6
			pts = append(pts, [2]float64{lng, lat})
		}
	}
	if len(pts) < 2 {
		return rawRoute{}, fmt.Errorf("polyline 解码失败")
	}
	return rawRoute{points: pts, distance: p.Distance, duration: p.Duration}, nil
}

func (m *MapManager) fetchOSRM(c MapConfig, from, to [2]float64, mode string) (rawRoute, error) {
	host := strings.TrimRight(strings.TrimSpace(c.Hosts["osrm"]), "/")
	if host == "" {
		host = "https://router.project-osrm.org"
	}
	profile := "driving"
	if mode == "walking" {
		profile = "foot"
	}
	path := fmt.Sprintf("%s/route/v1/%s/%.6f,%.6f;%.6f,%.6f?overview=full&geometries=geojson",
		host, profile, from[0], from[1], to[0], to[1])
	var r struct {
		Code   string `json:"code"`
		Routes []struct {
			Distance float64 `json:"distance"`
			Duration float64 `json:"duration"`
			Geometry struct {
				Coordinates [][2]float64 `json:"coordinates"`
			} `json:"geometry"`
		} `json:"routes"`
	}
	if err := httpGetJSON(m.node.client, path, &r); err != nil {
		return rawRoute{}, err
	}
	if r.Code != "Ok" || len(r.Routes) == 0 {
		return rawRoute{}, fmt.Errorf("code=%s", r.Code)
	}
	p := r.Routes[0]
	if len(p.Geometry.Coordinates) < 2 {
		return rawRoute{}, fmt.Errorf("无有效路径点")
	}
	return rawRoute{points: p.Geometry.Coordinates, distance: p.Distance, duration: p.Duration}, nil
}

/* ---------- 坐标系转换 ---------- */

const pi = math.Pi
const a = 6378245.0
const ee = 0.00669342162296594323

func outOfChina(lng, lat float64) bool {
	return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271
}
func transformLat(x, y float64) float64 {
	r := -100 + 2*x + 3*y + 0.2*y*y + 0.1*x*y + 0.2*math.Sqrt(math.Abs(x))
	r += (20*math.Sin(6*x*pi) + 20*math.Sin(2*x*pi)) * 2 / 3
	r += (20*math.Sin(y*pi) + 40*math.Sin(y/3*pi)) * 2 / 3
	r += (160*math.Sin(y/12*pi) + 320*math.Sin(y*pi/30)) * 2 / 3
	return r
}
func transformLng(x, y float64) float64 {
	r := 300 + x + 2*y + 0.1*x*x + 0.1*x*y + 0.1*math.Sqrt(math.Abs(x))
	r += (20*math.Sin(6*x*pi) + 20*math.Sin(2*x*pi)) * 2 / 3
	r += (20*math.Sin(x*pi) + 40*math.Sin(x/3*pi)) * 2 / 3
	r += (150*math.Sin(x/12*pi) + 300*math.Sin(x/30*pi)) * 2 / 3
	return r
}
func wgs84ToGCJ02(p [2]float64) [2]float64 {
	lng, lat := p[0], p[1]
	if outOfChina(lng, lat) {
		return p
	}
	dLat, dLng := transformLat(lng-105, lat-35), transformLng(lng-105, lat-35)
	rad := lat / 180 * pi
	magic := math.Sin(rad)
	magic = 1 - ee*magic*magic
	sq := math.Sqrt(magic)
	dLat, dLng = dLat*180/((a*(1-ee))/(magic*sq)*pi), dLng*180/(a/sq*math.Cos(rad)*pi)
	return [2]float64{lng + dLng, lat + dLat}
}
func gcj02ToWGS84(p [2]float64) [2]float64 {
	if outOfChina(p[0], p[1]) {
		return p
	}
	w := p
	for i := 0; i < 5; i++ {
		g := wgs84ToGCJ02(w)
		w = [2]float64{w[0] + (p[0] - g[0]), w[1] + (p[1] - g[1])}
	}
	return w
}
func bd09ToGCJ02(p [2]float64) [2]float64 {
	x, y := p[0]-0.0065, p[1]-0.006
	z := math.Sqrt(x*x+y*y) - 0.00002*math.Sin(y*pi*3000/180)
	theta := math.Atan2(y, x) - 0.000003*math.Cos(x*pi*3000/180)
	return [2]float64{z * math.Cos(theta), z * math.Sin(theta)}
}
func toWGS84(pts [][2]float64, crs string) [][2]float64 {
	out := make([][2]float64, 0, len(pts))
	for _, p := range pts {
		switch crs {
		case "BD-09":
			out = append(out, gcj02ToWGS84(bd09ToGCJ02(p)))
		case "GCJ-02":
			out = append(out, gcj02ToWGS84(p))
		default:
			out = append(out, p)
		}
	}
	return out
}

/* ---------- 带 fallback 的路线查询 ---------- */

func cacheKey(from, to [2]float64, mode, order string) string {
	s := fmt.Sprintf("%.6f,%.6f|%.6f,%.6f|%s|%s", from[0], from[1], to[0], to[1], mode, order)
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])[:24]
}

func (m *MapManager) route(from, to [2]float64, mode string, noCache bool) (RouteResult, error) {
	if mode == "" {
		mode = "driving"
	}
	order := m.activeOrder()
	if len(order) == 0 {
		return RouteResult{}, fmt.Errorf("没有可用的地图服务：请至少启用一家并填写 Key（OSRM 可留空）")
	}
	key := cacheKey(from, to, mode, strings.Join(order, ","))
	if !noCache {
		m.mu.Lock()
		c, ok := m.cache[key]
		m.mu.Unlock()
		if ok && nowSec()-c.TS < 600 {
			r := c.Result
			r.Cached = true
			return r, nil
		}
	}

	res := RouteResult{Attempts: []Attempt{}}
	for _, id := range order {
		p, _ := providerByID(id)
		var raw rawRoute
		var err error
		switch id {
		case "amap":
			raw, err = m.fetchAmap(m.config(), from, to, mode)
		case "baidu":
			raw, err = m.fetchBaidu(m.config(), from, to, mode)
		case "tencent":
			raw, err = m.fetchTencent(m.config(), from, to, mode)
		case "osrm":
			raw, err = m.fetchOSRM(m.config(), from, to, mode)
		default:
			err = fmt.Errorf("未实现")
		}
		if err != nil {
			res.Attempts = append(res.Attempts, Attempt{Provider: id, OK: false, Error: err.Error()})
			continue
		}
		res.Provider = id
		res.CRS = p.CRS
		res.Points = raw.points
		res.WGS84 = toWGS84(raw.points, p.CRS)
		res.Distance = raw.distance
		res.Duration = raw.duration
		res.Attempts = append(res.Attempts, Attempt{Provider: id, OK: true})
		break
	}
	if res.Provider == "" {
		return res, fmt.Errorf("所有地图服务均失败")
	}
	m.mu.Lock()
	m.cache[key] = CachedRoute{TS: nowSec(), Result: res}
	if len(m.cache) > 200 {
		for k, v := range m.cache {
			if nowSec()-v.TS > 3600 {
				delete(m.cache, k)
			}
		}
	}
	_ = writeJSON(m.cachePath, m.cache)
	m.mu.Unlock()
	return res, nil
}

func (m *MapManager) configHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case "GET":
		writeCORSJSON(w, 200, m.publicConfig())
	case "POST":
		body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err != nil {
			writeCORSJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		var c MapConfig
		if err := json.Unmarshal(body, &c); err != nil {
			writeCORSJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		if err := m.saveConfig(c); err != nil {
			writeCORSJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		writeCORSJSON(w, 200, map[string]interface{}{"ok": true, "config": m.publicConfig()})
	default:
		writeCORSJSON(w, 405, map[string]string{"error": "method"})
	}
}

func (m *MapManager) providersHandler(w http.ResponseWriter, r *http.Request) {
	writeCORSJSON(w, 200, map[string]interface{}{"providers": mapProviders})
}

func (m *MapManager) routeHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		writeCORSJSON(w, 405, map[string]string{"error": "method"})
		return
	}
	q := r.URL.Query()
	from, err := parseCoord(q.Get("from"))
	if err != nil {
		writeCORSJSON(w, 400, map[string]string{"error": "from: " + err.Error()})
		return
	}
	to, err := parseCoord(q.Get("to"))
	if err != nil {
		writeCORSJSON(w, 400, map[string]string{"error": "to: " + err.Error()})
		return
	}
	res, err := m.route(from, to, q.Get("mode"), q.Get("noCache") == "1")
	if err != nil {
		writeCORSJSON(w, 502, map[string]interface{}{"error": err.Error(), "attempts": res.Attempts})
		return
	}
	writeCORSJSON(w, 200, res)
}
