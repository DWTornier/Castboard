package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

/* 用本地 OSRM 兼容服务验证：按拖拽顺序降级、WGS-84 点集、缓存命中。
   不需要真实 Key，也不需要外网。 */
func TestRouteFallbackAndCache(t *testing.T) {
	fail := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "quota exceeded", http.StatusInternalServerError)
	}))
	defer fail.Close()

	osrm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"code": "Ok",
			"routes": []interface{}{map[string]interface{}{
				"distance": 1234.5,
				"duration": 300,
				"geometry": map[string]interface{}{
					"coordinates": [][2]float64{{121.4737, 31.2304}, {121.4800, 31.2500}, {121.5000, 31.2800}},
				},
			}},
		})
	}))
	defer osrm.Close()

	n, err := NewNode(Config{Group: "test", DataDir: t.TempDir(), Quiet: true})
	if err != nil {
		t.Fatal(err)
	}
	defer n.close()
	m := NewMapManager(n)
	if err := m.saveConfig(MapConfig{
		Order:   []string{"amap", "osrm", "baidu", "tencent"},
		Enabled: map[string]bool{"amap": true, "osrm": true, "baidu": false, "tencent": false},
		Keys:    map[string]string{"amap": "DUMMY"},
		Hosts:   map[string]string{"amap": fail.URL, "osrm": osrm.URL},
	}); err != nil {
		t.Fatal(err)
	}

	from, to := [2]float64{121.4737, 31.2304}, [2]float64{121.5000, 31.2800}
	res, err := m.route(from, to, "driving", false)
	if err != nil {
		t.Fatal(err)
	}
	if res.Provider != "osrm" {
		t.Fatalf("应降级到 osrm，实际 %s", res.Provider)
	}
	if len(res.Attempts) != 2 || res.Attempts[0].OK || !res.Attempts[1].OK {
		t.Fatalf("尝试链不正确：%+v", res.Attempts)
	}
	if len(res.WGS84) != 3 || res.WGS84[0][0] != 121.4737 || res.WGS84[2][1] != 31.2800 {
		t.Fatalf("WGS-84 点集错误：%+v", res.WGS84)
	}
	if res.Distance != 1234.5 || res.Duration != 300 {
		t.Fatal("距离/时长未透传")
	}
	res2, err := m.route(from, to, "driving", false)
	if err != nil {
		t.Fatal(err)
	}
	if !res2.Cached {
		t.Fatal("第二次应命中缓存")
	}
}

func TestActiveOrderSkipsDisabledAndMissingKey(t *testing.T) {
	n, err := NewNode(Config{Group: "test", DataDir: t.TempDir(), Quiet: true})
	if err != nil {
		t.Fatal(err)
	}
	defer n.close()
	m := NewMapManager(n)
	if err := m.saveConfig(MapConfig{
		Order:   []string{"amap", "baidu", "tencent", "osrm"},
		Enabled: map[string]bool{"amap": true, "baidu": true, "tencent": false, "osrm": true},
		Keys:    map[string]string{},
	}); err != nil {
		t.Fatal(err)
	}
	got := m.activeOrder()
	if len(got) != 1 || got[0] != "osrm" {
		t.Fatalf("只应剩下无需 Key 的 osrm，实际 %+v", got)
	}
}
