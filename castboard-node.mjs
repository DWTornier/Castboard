#!/usr/bin/env node
/* ============================================================
   Castboard · 局域网节点（零依赖，单文件）

   一条命令即可，不需要 Cloudflare、不需要 D1、不需要部署同步宿主：
     node castboard-node.mjs
     node castboard-node.mjs --port 8787 --udp-port 8788 --group home:Tornier

   它同时做四件事：
     1) 静态托管当前目录（index.html / app / service / mirror-mask.js）
     2) HTTP API：/castboard/event | state | all | who | peers（全带 CORS）
     3) UDP 广播自动发现同子网的其他 Castboard，支持手动加 peer 跨网段
     4) 事件 gossip：本机收事件后立即推给 peers，并定期从 peers 拉全量做补偿
        （_op / origin+originId 去重，避免回环）

   事件落盘在 data/events.json，peer 列表在 data/peers.json。
   客户端默认连 http://127.0.0.1:8787/castboard/event。
   ============================================================ */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400'
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJson(file, value) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2)); }
  catch (e) { console.error('[castboard] 写盘失败：' + e.message); }
}
function ipv4List() {
  return Object.values(os.networkInterfaces()).reduce((a, list) => a.concat(list || []), [])
    .filter(i => i && i.family === 'IPv4' && !i.internal)
    .map(i => ({ address: i.address, netmask: i.netmask || '255.255.255.0' }));
}
function broadcastAddresses() {
  const out = ['255.255.255.255'];
  ipv4List().forEach(i => {
    const a = i.address.split('.').map(Number), m = i.netmask.split('.').map(Number);
    const b = a.map((x, k) => (x & m[k]) | ((~m[k]) & 255)).join('.');
    if (out.indexOf(b) < 0) out.push(b);
  });
  return out;
}
function normalizeUrl(u) {
  let s = String(u || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  try { const x = new URL(s); return x.origin; } catch (e) { return ''; }
}
function opKey(e) {
  if (e.payload && e.payload._op) return 'op:' + e.payload._op;
  return 'raw:' + String(e.origin || '') + ':' + String(e.originId || e.id || '') + ':' + String(e.kind || '');
}

/* ---------- 出站 HTTP（不用 fetch，兼容旧 Node / Win7 上的 Node 12） ---------- */
function requestJson(method, url, body, ms) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(e); return; }
    const mod = u.protocol === 'https:' ? https : http;
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = mod.request(u, {
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) { reject(new Error('HTTP ' + res.statusCode)); return; }
        try { resolve(text ? JSON.parse(text) : {}); } catch (e) { reject(e); }
      });
    });
    req.setTimeout(ms || 2500, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

export function start(opts) {
  opts = opts || {};
  const DATA = path.resolve(opts.dataDir || path.join(ROOT, 'data'));
  const EVENTS_FILE = path.join(DATA, 'events.json');
  const PEERS_FILE = path.join(DATA, 'peers.json');
  const NODE_FILE = path.join(DATA, 'node.json');
  const port = parseInt(opts.port || arg('--port', '8787'), 10);
  const udpPort = parseInt(opts.udpPort || arg('--udp-port', '8788'), 10);
  const group = String(opts.group || arg('--group', 'home:default'));
  const name = String(opts.name || arg('--name', 'Castboard'));
  const service = 'tornier-mirror';
  const quiet = !!opts.quiet;

  fs.mkdirSync(DATA, { recursive: true });
  let nodeInfo = readJson(NODE_FILE, null);
  if (!nodeInfo || !nodeInfo.nodeId) {
    nodeInfo = { nodeId: 'n-' + crypto.randomBytes(8).toString('hex') };
    writeJson(NODE_FILE, nodeInfo);
  }
  const nodeId = nodeInfo.nodeId;
  const localUrls = ipv4List().map(i => 'http://' + i.address + ':' + port);
  const selfUrls = new Set(localUrls.map(normalizeUrl));
  selfUrls.add(normalizeUrl('http://127.0.0.1:' + port));
  selfUrls.add(normalizeUrl('http://localhost:' + port));

  let events = readJson(EVENTS_FILE, []);
  if (!Array.isArray(events)) events = [];
  let seq = events.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0);
  const seen = new Set(events.map(opKey));
  let lastUid = events.length ? String(events[events.length - 1].uid || nodeId) : nodeId;

  let peerList = readJson(PEERS_FILE, []);
  if (!Array.isArray(peerList)) peerList = [];
  const peers = new Map();
  peerList.forEach(p => { if (p && p.url) peers.set(p.url, p); });

  function saveEvents() {
    if (events.length > 5000) events = events.slice(-4000);
    writeJson(EVENTS_FILE, events);
  }
  function savePeers() { writeJson(PEERS_FILE, Array.from(peers.values())); }

  function announceUrlFor(peerUrl) {
    let host = '';
    try { host = new URL(peerUrl).hostname; } catch (e) { }
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
      return 'http://127.0.0.1:' + port;
    }
    return localUrls[0] || ('http://127.0.0.1:' + port);
  }
  function announceTo(p) {
    requestJson('POST', p.url + '/castboard/peers', {
      url: announceUrlFor(p.url), group: group, source: 'announce',
      nodeId: nodeId, name: name
    }, 2000).catch(function () { });
  }
  function addPeer(url, info) {
    const norm = normalizeUrl(url);
    if (!norm) return null;
    info = info || {};
    if (info.nodeId && info.nodeId === nodeId) return null;
    if (selfUrls.has(norm)) return null;
    const prev = peers.get(norm) || {};
    const src = info.source || prev.source || 'udp';
    const p = {
      url: norm,
      nodeId: info.nodeId || prev.nodeId || '',
      name: info.name || prev.name || '',
      group: info.group || prev.group || group,
      source: src,
      lastSeen: Date.now(),
      uid: info.uid || prev.uid || ''
    };
    peers.set(norm, p);
    savePeers();
    if (!prev.url && src !== 'announce' && src !== 'gossip') announceTo(p);
    return p;
  }
  function removePeer(url) {
    const norm = normalizeUrl(url);
    if (norm && peers.delete(norm)) { savePeers(); return true; }
    return false;
  }

  function peerJson() {
    return Array.from(peers.values()).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  }

  /* ---------- 事件合并 ---------- */
  function mergeEvent(incoming) {
    const key = opKey(incoming);
    if (seen.has(key)) return false;
    seen.add(key);
    incoming.id = ++seq;
    events.push(incoming);
    if (incoming.uid) lastUid = String(incoming.uid);
    saveEvents();
    return true;
  }
  function normalizeIncoming(b) {
    const p = b && b.payload ? b.payload : {};
    return {
      id: Number(b.id) || 0,
      originId: b.originId || (Number(b.id) || 0) || null,
      kind: String((b && b.kind) || 'event').slice(0, 40),
      uid: String((b && b.uid) || '').slice(0, 64),
      payload: p,
      ts: Number((b && b.ts) || 0) || Math.floor(Date.now() / 1000),
      group: String((b && b.group) || group).slice(0, 64),
      service: String((b && b.service) || service).slice(0, 64),
      origin: String((b && b.origin) || nodeId).slice(0, 64)
    };
  }
  function gossip(e) {
    const body = {
      kind: e.kind, uid: e.uid, payload: e.payload, ts: e.ts,
      group: e.group, service: e.service,
      origin: e.origin, originId: e.originId || e.id, id: e.id
    };
    Array.from(peers.values()).forEach(p => {
      if (p.nodeId && p.nodeId === e.origin) return;
      requestJson('POST', p.url + '/castboard/event', body, 2000).catch(() => { });
    });
  }
  async function probePeer(p) {
    try {
      const w = await requestJson('GET', p.url + '/castboard/who', null, 1500);
      if (w.nodeId === nodeId) { peers.delete(p.url); savePeers(); return; }
      p.nodeId = w.nodeId || p.nodeId;
      p.name = w.name || p.name;
      p.uid = w.uid || p.uid;
      p.group = w.group || p.group;
      p.lastSeen = Date.now();
      savePeers();
    } catch (e) { /* 对方离线，保留记录 */ }
  }
  async function syncPeers() {
    const list = peerJson();
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      try {
        const a = await requestJson('GET', p.url + '/castboard/all?group=' + encodeURIComponent(group), null, 2500);
        (a.events || []).forEach(b => {
          if (b.group && b.group !== group) return;
          mergeEvent(normalizeIncoming(b));
        });
      } catch (e) { }
      try {
        const r = await requestJson('GET', p.url + '/castboard/peers', null, 2000);
        (r.peers || []).forEach(q => addPeer(q.url, { nodeId: q.nodeId, name: q.name, group: q.group, source: 'gossip' }));
      } catch (e) { }
      if (!p.nodeId || !p.uid) await probePeer(p);
    }
  }

  /* ---------- UDP 广播 ---------- */
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('error', e => { if (!quiet) console.error('[castboard][udp] ' + e.message); });
  udp.on('message', (msg, rinfo) => {
    let b;
    try { b = JSON.parse(msg.toString('utf8')); } catch (e) { return; }
    if (!b || b.nodeId === nodeId || b.group !== group || !b.port) return;
    const p = addPeer('http://' + rinfo.address + ':' + b.port, {
      nodeId: b.nodeId, name: b.name, group: b.group, source: 'udp'
    });
    if (p && !p.uid) probePeer(p);
  });
  udp.bind(udpPort, '0.0.0.0', () => {
    try { udp.setBroadcast(true); } catch (e) { }
  });
  const beacon = Buffer.from(JSON.stringify({ nodeId, group, name, port, service }));
  function sendBeacon() {
    broadcastAddresses().forEach(addr => {
      try { udp.send(beacon, udpPort, addr); } catch (e) { }
    });
  }
  sendBeacon();
  const beaconTimer = setInterval(sendBeacon, 3000);
  const syncTimer = setInterval(syncPeers, 5000);

  /* ---------- HTTP ---------- */
  function send(res, code, obj) {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...CORS });
    res.end(body);
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let n = 0;
      req.on('data', c => {
        n += c.length;
        if (n > 1024 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        const s = Buffer.concat(chunks).toString('utf8');
        try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); }
      });
      req.on('error', reject);
    });
  }
  function isLoopback(addr) {
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }
  function statePayload(since, limit, grp) {
    const rows = events.filter(e => e.id > since && (!e.group || e.group === grp));
    const more = rows.length > limit;
    const out = rows.slice(0, limit).map(e => ({
      id: e.id, kind: e.kind, uid: e.uid, payload: e.payload, ts: e.ts
    }));
    return { events: out, next: out.length ? out[out.length - 1].id : since, hasMore: more };
  }

  const server = http.createServer((req, res) => {
    let u;
    try { u = new URL(req.url, 'http://localhost'); } catch (e) { send(res, 400, { error: 'bad url' }); return; }
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }

    (async () => {
      const p = u.pathname;

      if (p === '/castboard/who' && req.method === 'GET') {
        return send(res, 200, {
          uid: lastUid, nodeId, group, service, app: 'castboard', name,
          version: 1, endpoints: localUrls, ts: Math.floor(Date.now() / 1000)
        });
      }
      if (p === '/castboard/peers' && req.method === 'GET') {
        return send(res, 200, { peers: peerJson(), self: { nodeId, url: localUrls[0] || ('http://127.0.0.1:' + port), group } });
      }
      if (p === '/castboard/peers' && req.method === 'POST') {
        const b = await readBody(req);
        const added = addPeer(b.url, {
          source: b.source || 'manual', group: b.group || group,
          nodeId: b.nodeId || '', name: b.name || ''
        });
        if (added) await probePeer(added);
        return send(res, 200, { ok: !!added, peers: peerJson() });
      }
      if (p === '/castboard/peers' && req.method === 'DELETE') {
        const b = await readBody(req);
        return send(res, 200, { ok: removePeer(b.url), peers: peerJson() });
      }
      if (p === '/castboard/state' && req.method === 'GET') {
        const since = parseInt(u.searchParams.get('since') || '0', 10) || 0;
        const limit = Math.min(Math.max(parseInt(u.searchParams.get('limit') || '200', 10) || 200, 1), 1000);
        const grp = u.searchParams.get('group') || group;
        return send(res, 200, statePayload(since, limit, grp));
      }
      if (p === '/castboard/all' && req.method === 'GET') {
        const grp = u.searchParams.get('group') || group;
        const all = events.filter(e => !e.group || e.group === grp).slice(-2000);
        return send(res, 200, { events: all, nodeId });
      }
      if (p === '/castboard/event' && req.method === 'POST') {
        const b = await readBody(req);
        const incoming = normalizeIncoming(b);
        if (incoming.group !== group && group) incoming.group = group;
        const fresh = mergeEvent(incoming);
        if (fresh) gossip(incoming);
        return send(res, 200, { ok: true, id: incoming.id, duplicate: !fresh });
      }

      /* Layout 文件（存程序目录 layouts/，与设备无关，仅本机） */
      if (p === '/api/layouts' || p.startsWith('/api/layouts/')) {
        if (!isLoopback(req.socket.remoteAddress)) { send(res, 403, { error: 'layouts local only' }); return; }
        const rel = decodeURIComponent(p.slice('/api/layouts'.length)).replace(/^\/+/, '');
        const layoutsDir = path.join(ROOT, 'layouts');
        fs.mkdirSync(layoutsDir, { recursive: true });
        if (req.method === 'GET' && !rel) {
          const files = fs.readdirSync(layoutsDir).filter(f => f.endsWith('.json')).map(f => {
            const st = fs.statSync(path.join(layoutsDir, f));
            return { name: f, size: st.size, mtime: st.mtimeMs };
          }).sort((a, b) => b.mtime - a.mtime);
          return send(res, 200, { dir: layoutsDir, files });
        }
        if (!rel || rel.includes('..') || rel.includes('/') || rel.includes('\\')) { send(res, 400, { error: 'bad name' }); return; }
        const name = rel.endsWith('.json') ? rel : rel + '.json';
        const file = path.join(layoutsDir, name);
        if (req.method === 'GET') {
          if (!fs.existsSync(file)) { send(res, 404, { error: 'not found' }); return; }
          const body = fs.readFileSync(file);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...CORS });
          res.end(body); return;
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const b = await readBody(req);
          fs.writeFileSync(file, JSON.stringify(b, null, 2), 'utf8');
          return send(res, 200, { ok: true, name });
        }
        if (req.method === 'DELETE') {
          if (fs.existsSync(file)) fs.unlinkSync(file);
          return send(res, 200, { ok: true });
        }
        send(res, 405, { error: 'method' }); return;
      }

      /* 静态文件 */
      if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, { error: 'method' }); return; }
      let rel = decodeURIComponent(p === '/' ? 'index.html' : p.slice(1));
      if (rel.indexOf('data/') === 0 || rel.indexOf('.git/') === 0) { send(res, 403, { error: 'forbidden' }); return; }
      const file = path.resolve(ROOT, rel);
      if (file !== ROOT && file.indexOf(ROOT + path.sep) !== 0) { send(res, 403, { error: 'forbidden' }); return; }
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { send(res, 404, { error: 'not found' }); return; }
      const body = fs.readFileSync(file);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Content-Length': body.length, ...CORS
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    })().catch(e => send(res, 400, { error: e.message }));
  });

  server.listen(port, '0.0.0.0', () => {
    if (!quiet) {
      console.log('[castboard] 节点 ' + nodeId + ' · 组 ' + group);
      console.log('[castboard] 打开 http://127.0.0.1:' + port + '/');
      localUrls.forEach(x => console.log('[castboard]   局域网可用：' + x));
    }
  });

  return {
    port, udpPort, group, nodeId, server, udp,
    peers: peerJson,
    addPeer, removePeer,
    events: () => events.slice(),
    close: function () {
      clearInterval(beaconTimer); clearInterval(syncTimer);
      try { udp.close(); } catch (e) { }
      return new Promise(r => server.close(r));
    }
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const node = start();
  const bye = () => node.close().then(() => process.exit(0));
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}
