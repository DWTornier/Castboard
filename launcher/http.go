package main

/* HTTP 层：静态托管 + Castboard 事件/发现 API + 地图配置/路线代理
   /api/map/config 只对 127.0.0.1 开放（key 绝不能被局域网其他设备读到）。 */

import (
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
)

// Windows 注册表的 MIME 映射常把 .js/.css 写成 text/plain，
// 会让 Chromium 拒绝执行脚本，所以静态类型必须显式指定。
var staticMIME = map[string]string{
	".html": "text/html; charset=utf-8",
	".js":   "text/javascript; charset=utf-8",
	".mjs":  "text/javascript; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg":  "image/svg+xml",
	".woff2": "font/woff2",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".ico":   "image/x-icon",
}

var corsHeaders = map[string]string{
	"Access-Control-Allow-Origin":  "*",
	"Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type",
	"Access-Control-Max-Age":       "86400",
}

func writeCORSJSON(w http.ResponseWriter, status int, v interface{}) {
	for k, val := range corsHeaders {
		w.Header().Set(k, val)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func isLoopback(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}

func normalizeEvent(b Event, n *Node) Event {
	if b.Kind == "" {
		b.Kind = "event"
	}
	if len(b.Kind) > 40 {
		b.Kind = b.Kind[:40]
	}
	if len(b.UID) > 64 {
		b.UID = b.UID[:64]
	}
	if len(b.Payload) == 0 {
		b.Payload = json.RawMessage("{}")
	}
	if b.TS == 0 {
		b.TS = nowSec()
	}
	b.Group = n.cfg.Group
	if b.Service == "" {
		b.Service = n.cfg.Service
	}
	if b.Origin == "" {
		b.Origin = n.nodeID
	}
	return b
}

type Server struct {
	node *Node
	maps *MapManager
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		for k, v := range corsHeaders {
			w.Header().Set(k, v)
		}
		w.WriteHeader(204)
		return
	}
	p := r.URL.Path

	switch p {
	case "/castboard/who":
		if r.Method == "GET" {
			writeCORSJSON(w, 200, s.node.who())
			return
		}
	case "/castboard/peers":
		if r.Method == "GET" {
			self := "http://127.0.0.1:" + strconv.Itoa(s.node.cfg.Port)
			if len(s.node.localURLs) > 0 {
				self = s.node.localURLs[0]
			}
			writeCORSJSON(w, 200, map[string]interface{}{
				"peers": s.node.peersSnapshot(),
				"self":  map[string]interface{}{"nodeId": s.node.nodeID, "url": self, "group": s.node.cfg.Group},
			})
			return
		}
		if r.Method == "POST" || r.Method == "DELETE" {
			body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
			if err != nil {
				writeCORSJSON(w, 400, map[string]string{"error": err.Error()})
				return
			}
			var b struct {
				URL     string `json:"url"`
				Group   string `json:"group"`
				Source  string `json:"source"`
				NodeID  string `json:"nodeId"`
				Name    string `json:"name"`
			}
			_ = json.Unmarshal(body, &b)
			if r.Method == "DELETE" {
				ok := s.node.removePeer(b.URL)
				writeCORSJSON(w, 200, map[string]interface{}{"ok": ok, "peers": s.node.peersSnapshot()})
				return
			}
			added := s.node.addPeer(b.URL, Peer{
				Group: b.Group, Source: b.Source, NodeID: b.NodeID, Name: b.Name,
			})
			if added != nil {
				s.node.probePeer(added.URL)
			}
			writeCORSJSON(w, 200, map[string]interface{}{"ok": added != nil, "peers": s.node.peersSnapshot()})
			return
		}
	case "/castboard/state":
		if r.Method == "GET" {
			since, _ := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			if limit <= 0 || limit > 1000 {
				limit = 200
			}
			grp := r.URL.Query().Get("group")
			if grp == "" {
				grp = s.node.cfg.Group
			}
			writeCORSJSON(w, 200, s.node.statePayload(since, limit, grp))
			return
		}
	case "/castboard/all":
		if r.Method == "GET" {
			grp := r.URL.Query().Get("group")
			if grp == "" {
				grp = s.node.cfg.Group
			}
			s.node.mu.Lock()
			out := []Event{}
			for _, e := range s.node.events {
				if e.Group == "" || e.Group == grp {
					out = append(out, e)
				}
			}
			if len(out) > 2000 {
				out = out[len(out)-2000:]
			}
			s.node.mu.Unlock()
			writeCORSJSON(w, 200, map[string]interface{}{"events": out, "nodeId": s.node.nodeID})
			return
		}
	case "/castboard/event":
		if r.Method == "POST" {
			body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
			if err != nil {
				writeCORSJSON(w, 400, map[string]string{"error": err.Error()})
				return
			}
			var b Event
			if err := json.Unmarshal(body, &b); err != nil {
				writeCORSJSON(w, 400, map[string]string{"error": err.Error()})
				return
			}
			e := normalizeEvent(b, s.node)
			fresh := s.node.mergeEvent(&e)
			if fresh {
				go s.node.gossip(e)
			}
			writeCORSJSON(w, 200, map[string]interface{}{"ok": true, "id": e.ID, "duplicate": !fresh})
			return
		}
	case "/api/map/providers":
		if r.Method == "GET" {
			s.maps.providersHandler(w, r)
			return
		}
	case "/api/map/config":
		if !isLoopback(r) {
			writeCORSJSON(w, 403, map[string]string{"error": "Key 配置只允许本机访问"})
			return
		}
		s.maps.configHandler(w, r)
		return
	case "/api/route":
		s.maps.routeHandler(w, r)
		return
	case "/api/health":
		writeCORSJSON(w, 200, map[string]interface{}{"ok": true, "app": "castboard", "nodeId": s.node.nodeID, "ts": nowSec()})
		return
	}

	// 静态文件
	if r.Method != "GET" && r.Method != "HEAD" {
		writeCORSJSON(w, 405, map[string]string{"error": "method"})
		return
	}
	rel := strings.TrimPrefix(p, "/")
	if rel == "" {
		rel = "index.html"
	}
	clean := path.Clean(rel)
	if clean == "." || strings.HasPrefix(clean, "..") {
		writeCORSJSON(w, 403, map[string]string{"error": "forbidden"})
		return
	}
	data, err := webFS.ReadFile("web/" + clean)
	if err != nil {
		writeCORSJSON(w, 404, map[string]string{"error": "not found: " + clean})
		return
	}
	ext := strings.ToLower(path.Ext(clean))
	ct, ok := staticMIME[ext]
	if !ok {
		ct = mime.TypeByExtension(ext)
		if ct == "" {
			ct = "application/octet-stream"
		}
	}
	for k, v := range corsHeaders {
		w.Header().Set(k, v)
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(200)
	if r.Method != "HEAD" {
		_, _ = w.Write(data)
	}
}

func (s *Server) Listen(addr string) *http.Server {
	h := &http.Server{
		Addr:              addr,
		Handler:           s,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		_ = h.ListenAndServe()
	}()
	return h
}
