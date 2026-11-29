package main

/* 事件流 / peer 发现 / gossip —— castboard-node.mjs 的 Go 移植
   保持同样的 HTTP 契约，浏览器端无需任何改动。 */

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Config struct {
	Port    int
	UDPPort int
	Group   string
	Name    string
	DataDir string
	Service string
	Quiet   bool
}

type Event struct {
	ID       int64           `json:"id"`
	OriginID int64           `json:"originId"`
	Kind     string          `json:"kind"`
	UID      string          `json:"uid"`
	Payload  json.RawMessage `json:"payload"`
	TS       int64           `json:"ts"`
	Group    string          `json:"group"`
	Service  string          `json:"service"`
	Origin   string          `json:"origin"`
}

type Peer struct {
	URL      string `json:"url"`
	NodeID   string `json:"nodeId"`
	Name     string `json:"name"`
	Group    string `json:"group"`
	Source   string `json:"source"`
	LastSeen int64  `json:"lastSeen"`
	UID      string `json:"uid"`
}

type Node struct {
	cfg       Config
	nodeID    string
	dataDir   string
	mu        sync.Mutex
	events    []Event
	seq       int64
	seen      map[string]bool
	peers     map[string]*Peer
	lastUID   string
	localURLs []string
	selfURLs  map[string]bool
	udp       *net.UDPConn
	client    *http.Client
}

func nowSec() int64 { return time.Now().Unix() }

func readJSON(path string, dst interface{}) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}

func writeJSON(path string, v interface{}) error {
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0644)
}

func normalizeURL(raw string) string {
	s := strings.TrimSpace(strings.TrimRight(raw, "/"))
	if s == "" {
		return ""
	}
	if !strings.HasPrefix(strings.ToLower(s), "http://") && !strings.HasPrefix(strings.ToLower(s), "https://") {
		s = "http://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func localIPv4() []string {
	out := []string{}
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil || n.IP.IsLoopback() {
				continue
			}
			out = append(out, n.IP.To4().String())
		}
	}
	return out
}

func broadcastAddrs() []string {
	out := []string{"255.255.255.255"}
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil || n.IP.IsLoopback() {
				continue
			}
			ip, mask := n.IP.To4(), net.IP(n.Mask).To4()
			if len(mask) != 4 {
				continue
			}
			b := make(net.IP, 4)
			for k := 0; k < 4; k++ {
				b[k] = ip[k] | ^mask[k]
			}
			s := b.String()
			dup := false
			for _, x := range out {
				if x == s {
					dup = true
					break
				}
			}
			if !dup {
				out = append(out, s)
			}
		}
	}
	return out
}

func NewNode(cfg Config) (*Node, error) {
	if cfg.Port <= 0 {
		cfg.Port = 8787
	}
	if cfg.UDPPort <= 0 {
		cfg.UDPPort = 8788
	}
	if cfg.Group == "" {
		cfg.Group = "home:default"
	}
	if cfg.Name == "" {
		cfg.Name = "Castboard"
	}
	if cfg.Service == "" {
		cfg.Service = "tornier-mirror"
	}
	if cfg.DataDir == "" {
		exe, _ := os.Executable()
		cfg.DataDir = filepath.Join(filepath.Dir(exe), "data")
	}
	if err := os.MkdirAll(cfg.DataDir, 0755); err != nil {
		return nil, err
	}

	n := &Node{
		cfg:      cfg,
		dataDir:  cfg.DataDir,
		seen:     map[string]bool{},
		peers:    map[string]*Peer{},
		selfURLs: map[string]bool{},
		client:   &http.Client{Timeout: 4 * time.Second},
	}

	var info struct{ NodeID string `json:"nodeId"` }
	if err := readJSON(filepath.Join(cfg.DataDir, "node.json"), &info); err != nil || info.NodeID == "" {
		b := make([]byte, 8)
		_, _ = rand.Read(b)
		info.NodeID = "n-" + hex.EncodeToString(b)
		_ = writeJSON(filepath.Join(cfg.DataDir, "node.json"), info)
	}
	n.nodeID = info.NodeID

	for _, ip := range localIPv4() {
		n.localURLs = append(n.localURLs, fmt.Sprintf("http://%s:%d", ip, cfg.Port))
		u := fmt.Sprintf("http://%s:%d", ip, cfg.Port)
		n.selfURLs[normalizeURL(u)] = true
	}
	n.selfURLs[normalizeURL(fmt.Sprintf("http://127.0.0.1:%d", cfg.Port))] = true
	n.selfURLs[normalizeURL(fmt.Sprintf("http://localhost:%d", cfg.Port))] = true

	_ = readJSON(filepath.Join(cfg.DataDir, "events.json"), &n.events)
	for _, e := range n.events {
		if e.ID > n.seq {
			n.seq = e.ID
		}
		n.seen[opKey(e)] = true
		if e.UID != "" {
			n.lastUID = e.UID
		}
	}
	if n.lastUID == "" {
		n.lastUID = n.nodeID
	}
	var pl []Peer
	_ = readJSON(filepath.Join(cfg.DataDir, "peers.json"), &pl)
	for i := range pl {
		p := pl[i]
		if p.URL != "" && !n.selfURLs[p.URL] {
			n.peers[p.URL] = &p
		}
	}
	return n, nil
}

func (n *Node) logf(format string, a ...interface{}) {
	if !n.cfg.Quiet {
		fmt.Printf("[castboard] "+format+"\n", a...)
	}
}

func opKey(e Event) string {
	var p map[string]interface{}
	if len(e.Payload) > 0 && json.Unmarshal(e.Payload, &p) == nil {
		if v, ok := p["_op"].(string); ok && v != "" {
			return "op:" + v
		}
	}
	id := e.OriginID
	if id == 0 {
		id = e.ID
	}
	if id == 0 {
		// 本地新事件还没分配 seq，用 uid/kind/ts 兜底，避免同类事件互相覆盖
		return "raw:" + e.Origin + ":" + e.UID + ":" + e.Kind + ":" + strconv.FormatInt(e.TS, 10)
	}
	return "raw:" + e.Origin + ":" + strconv.FormatInt(id, 10) + ":" + e.Kind
}

func (n *Node) saveEventsLocked() {
	_ = writeJSON(filepath.Join(n.dataDir, "events.json"), n.events)
}
func (n *Node) savePeersLocked() {
	list := make([]Peer, 0, len(n.peers))
	for _, p := range n.peers {
		list = append(list, *p)
	}
	_ = writeJSON(filepath.Join(n.dataDir, "peers.json"), list)
}

func (n *Node) mergeEvent(e *Event) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	k := opKey(*e)
	if n.seen[k] {
		return false
	}
	n.seen[k] = true
	n.seq++
	e.ID = n.seq
	if e.OriginID == 0 {
		e.OriginID = e.ID
	}
	n.events = append(n.events, *e)
	if e.UID != "" {
		n.lastUID = e.UID
	}
	if len(n.events) > 5000 {
		n.events = append([]Event{}, n.events[len(n.events)-4000:]...)
	}
	n.saveEventsLocked()
	return true
}

func (n *Node) peersSnapshot() []Peer {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := make([]Peer, 0, len(n.peers))
	for _, p := range n.peers {
		out = append(out, *p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].LastSeen > out[j].LastSeen })
	return out
}

func (n *Node) announceURLFor(peerURL string) string {
	u, err := url.Parse(peerURL)
	if err == nil {
		h := u.Hostname()
		if h == "127.0.0.1" || h == "localhost" || h == "::1" {
			return fmt.Sprintf("http://127.0.0.1:%d", n.cfg.Port)
		}
	}
	if len(n.localURLs) > 0 {
		return n.localURLs[0]
	}
	return fmt.Sprintf("http://127.0.0.1:%d", n.cfg.Port)
}

func (n *Node) announceTo(p Peer) {
	body := map[string]interface{}{
		"url": n.announceURLFor(p.URL), "group": n.cfg.Group, "source": "announce",
		"nodeId": n.nodeID, "name": n.cfg.Name,
	}
	n.postJSON(p.URL+"/castboard/peers", body)
}

func (n *Node) addPeer(raw string, info Peer) *Peer {
	u := normalizeURL(raw)
	if u == "" || n.selfURLs[u] {
		return nil
	}
	if info.NodeID != "" && info.NodeID == n.nodeID {
		return nil
	}
	n.mu.Lock()
	prev, existed := n.peers[u]
	src := info.Source
	if src == "" {
		if existed {
			src = prev.Source
		} else {
			src = "udp"
		}
	}
	p := Peer{
		URL: u, NodeID: info.NodeID, Name: info.Name,
		Group: info.Group, Source: src, LastSeen: time.Now().UnixMilli(), UID: info.UID,
	}
	if existed {
		if p.NodeID == "" {
			p.NodeID = prev.NodeID
		}
		if p.Name == "" {
			p.Name = prev.Name
		}
		if p.Group == "" {
			p.Group = prev.Group
		}
		if p.UID == "" {
			p.UID = prev.UID
		}
	}
	if p.Group == "" {
		p.Group = n.cfg.Group
	}
	n.peers[u] = &p
	n.savePeersLocked()
	n.mu.Unlock()
	if !existed && src != "announce" && src != "gossip" {
		n.announceTo(p)
	}
	return &p
}

func (n *Node) removePeer(raw string) bool {
	u := normalizeURL(raw)
	n.mu.Lock()
	defer n.mu.Unlock()
	if _, ok := n.peers[u]; !ok {
		return false
	}
	delete(n.peers, u)
	n.savePeersLocked()
	return true
}

func (n *Node) postJSON(target string, body interface{}) {
	b, _ := json.Marshal(body)
	req, err := http.NewRequest("POST", target, bytes.NewReader(b))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := n.client.Do(req)
	if err == nil {
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
	}
}

func (n *Node) getJSON(target string, dst interface{}) error {
	resp, err := n.client.Get(target)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(dst)
}

func (n *Node) probePeer(u string) {
	var w struct {
		NodeID string `json:"nodeId"`
		UID    string `json:"uid"`
		Name   string `json:"name"`
		Group  string `json:"group"`
	}
	if err := n.getJSON(u+"/castboard/who", &w); err != nil {
		return
	}
	if w.NodeID == n.nodeID {
		_ = n.removePeer(u)
		return
	}
	n.mu.Lock()
	if p, ok := n.peers[u]; ok {
		if w.NodeID != "" {
			p.NodeID = w.NodeID
		}
		if w.UID != "" {
			p.UID = w.UID
		}
		if w.Name != "" {
			p.Name = w.Name
		}
		if w.Group != "" {
			p.Group = w.Group
		}
		p.LastSeen = time.Now().UnixMilli()
		n.savePeersLocked()
	}
	n.mu.Unlock()
}

func (n *Node) gossip(e Event) {
	body := Event{
		ID: e.ID, OriginID: e.OriginID, Kind: e.Kind, UID: e.UID, Payload: e.Payload,
		TS: e.TS, Group: e.Group, Service: e.Service, Origin: e.Origin,
	}
	for _, p := range n.peersSnapshot() {
		if p.NodeID != "" && p.NodeID == e.Origin {
			continue
		}
		go n.postJSON(p.URL+"/castboard/event", body)
	}
}

func (n *Node) syncPeers() {
	for _, p := range n.peersSnapshot() {
		var all struct {
			Events []Event `json:"events"`
		}
		if err := n.getJSON(p.URL+"/castboard/all?group="+url.QueryEscape(n.cfg.Group), &all); err == nil {
			for _, e := range all.Events {
				if e.Group != "" && e.Group != n.cfg.Group {
					continue
				}
				if len(e.Payload) == 0 {
					e.Payload = json.RawMessage("{}")
				}
				if e.TS == 0 {
					e.TS = nowSec()
				}
				if e.Origin == "" {
					e.Origin = p.NodeID
				}
				n.mergeEvent(&e)
			}
		}
		var pr struct {
			Peers []Peer `json:"peers"`
		}
		if err := n.getJSON(p.URL+"/castboard/peers", &pr); err == nil {
			for _, q := range pr.Peers {
				n.addPeer(q.URL, Peer{NodeID: q.NodeID, Name: q.Name, Group: q.Group, Source: "gossip"})
			}
		}
		if p.NodeID == "" || p.UID == "" {
			n.probePeer(p.URL)
		}
	}
}

func (n *Node) startUDP() {
	addr := &net.UDPAddr{IP: net.IPv4zero, Port: n.cfg.UDPPort}
	c, err := net.ListenUDP("udp4", addr)
	if err != nil {
		n.logf("UDP 监听失败（自动发现不可用）：%v", err)
		return
	}
	n.udp = c
	beacon, _ := json.Marshal(map[string]interface{}{
		"nodeId": n.nodeID, "group": n.cfg.Group, "name": n.cfg.Name,
		"port": n.cfg.Port, "service": n.cfg.Service,
	})
	send := func() {
		for _, a := range broadcastAddrs() {
			dst := &net.UDPAddr{IP: net.ParseIP(a), Port: n.cfg.UDPPort}
			_, _ = c.WriteToUDP(beacon, dst)
		}
	}
	send()
	go func() {
		t := time.NewTicker(3 * time.Second)
		defer t.Stop()
		for range t.C {
			send()
		}
	}()
	go func() {
		buf := make([]byte, 2048)
		for {
			ln, src, err := c.ReadFromUDP(buf)
			if err != nil {
				return
			}
			var b struct {
				NodeID string `json:"nodeId"`
				Group  string `json:"group"`
				Name   string `json:"name"`
				Port   int    `json:"port"`
			}
			if json.Unmarshal(buf[:ln], &b) != nil || b.NodeID == "" || b.NodeID == n.nodeID || b.Group != n.cfg.Group || b.Port <= 0 {
				continue
			}
			p := n.addPeer(fmt.Sprintf("http://%s:%d", src.IP.String(), b.Port), Peer{
				NodeID: b.NodeID, Name: b.Name, Group: b.Group, Source: "udp",
			})
			if p != nil && p.UID == "" {
				go n.probePeer(p.URL)
			}
		}
	}()
	go func() {
		t := time.NewTicker(5 * time.Second)
		defer t.Stop()
		for range t.C {
			n.syncPeers()
		}
	}()
}

func (n *Node) close() {
	if n.udp != nil {
		_ = n.udp.Close()
	}
}

func (n *Node) who() map[string]interface{} {
	n.mu.Lock()
	uid := n.lastUID
	n.mu.Unlock()
	return map[string]interface{}{
		"uid": uid, "nodeId": n.nodeID, "group": n.cfg.Group, "service": n.cfg.Service,
		"app": "castboard", "name": n.cfg.Name, "version": 2,
		"endpoints": n.localURLs, "ts": nowSec(),
	}
}

func (n *Node) statePayload(since int64, limit int, group string) map[string]interface{} {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := []map[string]interface{}{}
	more := false
	for _, e := range n.events {
		if e.ID <= since || (e.Group != "" && e.Group != group) {
			continue
		}
		if len(out) >= limit {
			more = true
			break
		}
		out = append(out, map[string]interface{}{
			"id": e.ID, "kind": e.Kind, "uid": e.UID, "payload": e.Payload, "ts": e.TS,
		})
	}
	next := since
	if len(out) > 0 {
		next = out[len(out)-1]["id"].(int64)
	}
	return map[string]interface{}{"events": out, "next": next, "hasMore": more}
}
