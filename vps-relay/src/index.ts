import crypto from 'node:crypto';
import http from 'node:http';
import { URL } from 'node:url';
import dotenv from 'dotenv';
import { WebSocket, WebSocketServer } from 'ws';

dotenv.config();

const BIND_HOST = process.env.BIND_HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const TUNNEL_SECRET = (process.env.TUNNEL_SECRET || '').trim();
const ALLOWED_NODE_IDS = (process.env.ALLOWED_NODE_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const FORWARD_TIMEOUT_MS = Number(process.env.FORWARD_TIMEOUT_MS || 65_000);
const MAX_BODY_BYTES = 5 * 1024 * 1024;

if (!TUNNEL_SECRET || TUNNEL_SECRET.length < 24 || TUNNEL_SECRET.startsWith('CHANGE_ME')) {
  console.error('[Relay] FATAL: TUNNEL_SECRET must be set to a strong secret (>=24 chars) in .env');
  process.exit(1);
}

interface PendingHttp {
  resolve: (res: { status: number; headers: Record<string, string>; body: Buffer }) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveHost {
  nodeId: string;
  ws: WebSocket;
  connectedAt: string;
  lastSeenAt: number;
}

let activeHost: ActiveHost | null = null;
const pendingHttp = new Map<string, PendingHttp>();
const proxiedClients = new Map<string, WebSocket>();

// Lightweight sliding-window edge rate limiter
const edgeBuckets = new Map<string, number[]>();
function allowRate(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const list = (edgeBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxRequests) {
    edgeBuckets.set(key, list);
    return false;
  }
  list.push(now);
  edgeBuckets.set(key, list);
  return true;
}

function getClientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  return req.socket.remoteAddress || 'unknown';
}

function verifyTunnelHandshake(req: http.IncomingMessage): { ok: boolean; nodeId: string; reason?: string } {
  const nodeId = String(req.headers['x-node-id'] || '').trim();
  const tsStr = String(req.headers['x-tunnel-timestamp'] || '').trim();
  const sig = String(req.headers['x-tunnel-signature'] || '').trim();

  if (!nodeId || !tsStr || !sig) {
    return { ok: false, nodeId: '', reason: 'Missing tunnel auth headers' };
  }
  if (ALLOWED_NODE_IDS.length > 0 && !ALLOWED_NODE_IDS.includes(nodeId)) {
    return { ok: false, nodeId, reason: 'Node ID not allowed' };
  }
  const ts = Number(tsStr);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 60) {
    return { ok: false, nodeId, reason: 'Timestamp out of window' };
  }

  const expected = crypto
    .createHmac('sha256', TUNNEL_SECRET)
    .update(`${nodeId}:${tsStr}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf-8');
  const actualBuf = Buffer.from(sig, 'utf-8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return { ok: false, nodeId, reason: 'Invalid HMAC signature' };
  }
  return { ok: true, nodeId };
}

function setSecurityHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Device-Name');
  res.setHeader('Access-Control-Max-Age', '86400');
}

const server = http.createServer((req, res) => {
  setSecurityHeaders(req, res);
  const clientIp = getClientIp(req);
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // Answer CORS preflight directly at VPS edge so mobile WebView never sees opaque 503/CORS failures
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === '/relay/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        hostOnline: Boolean(activeHost && activeHost.ws.readyState === WebSocket.OPEN),
        nodeId: activeHost?.nodeId || null,
        connectedAt: activeHost?.connectedAt || null,
      }),
    );
    return;
  }

  // Edge rate limits
  if (url.pathname === '/api/auth/login' && !allowRate(`login:${clientIp}`, 15, 60_000)) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: '登录请求过于频繁，请稍后再试' }));
    return;
  }
  if (!allowRate(`global:${clientIp}`, 180, 60_000)) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: '请求过于频繁，请稍后再试' }));
    return;
  }

  if (!activeHost || activeHost.ws.readyState !== WebSocket.OPEN) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: '家中电脑宿主机当前离线，请先在电脑双击「一键启动AntiLink.bat」' }));
    return;
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let aborted = false;

  req.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) {
      aborted = true;
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Payload too large' }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    if (!activeHost || activeHost.ws.readyState !== WebSocket.OPEN) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '宿主机隧道断开' }));
      return;
    }

    const reqId = crypto.randomUUID();
    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      // Strip internal/spoofable headers
      if (lower === 'x-via-vps-tunnel' || lower === 'x-tunnel-signature') continue;
      forwardHeaders[lower] = Array.isArray(v) ? v.join(', ') : String(v);
    }

    const bodyBuf = Buffer.concat(chunks);
    const promise = new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingHttp.delete(reqId);
        reject(new Error('宿主机响应超时'));
      }, FORWARD_TIMEOUT_MS);
      pendingHttp.set(reqId, { resolve, reject, timer });
    });

    activeHost.ws.send(
      JSON.stringify({
        type: 'http_req',
        id: reqId,
        method: req.method || 'GET',
        path: req.url || '/',
        headers: forwardHeaders,
        bodyBase64: bodyBuf.length > 0 ? bodyBuf.toString('base64') : undefined,
        clientIp,
      }),
    );

    promise
      .then((forwarded) => {
        const outHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(forwarded.headers || {})) {
          const lower = k.toLowerCase();
          if (
            [
              'transfer-encoding',
              'connection',
              'keep-alive',
              'cross-origin-resource-policy',
              'access-control-allow-origin',
              'access-control-allow-credentials',
              'access-control-allow-methods',
              'access-control-allow-headers',
            ].includes(lower)
          ) {
            continue;
          }
          outHeaders[k] = v;
        }
        res.writeHead(forwarded.status, outHeaders);
        res.end(forwarded.body);
      })
      .catch((err) => {
        if (!res.headersSent) {
          res.writeHead(504, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: (err as Error).message }));
        }
      });
  });
});

const tunnelWss = new WebSocketServer({ noServer: true });
const clientWss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/tunnel') {
    const check = verifyTunnelHandshake(req);
    if (!check.ok) {
      console.warn(`[Relay] Rejected tunnel from ${getClientIp(req)}: ${check.reason}`);
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    tunnelWss.handleUpgrade(req, socket, head, (ws) => {
      if (activeHost && activeHost.ws.readyState === WebSocket.OPEN) {
        activeHost.ws.close(1000, 'Replaced by newer host connection');
      }
      activeHost = {
        nodeId: check.nodeId,
        ws,
        connectedAt: new Date().toISOString(),
        lastSeenAt: Date.now(),
      };
      console.log(`[Relay] Host node "${check.nodeId}" connected from ${getClientIp(req)}`);

      ws.on('message', (raw) => {
        if (activeHost) activeHost.lastSeenAt = Date.now();
        try {
          const msg = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>;
          if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
            return;
          }
          if (msg.type === 'http_res') {
            const id = String(msg.id || '');
            const pending = pendingHttp.get(id);
            if (!pending) return;
            clearTimeout(pending.timer);
            pendingHttp.delete(id);
            pending.resolve({
              status: Number(msg.status || 200),
              headers: (msg.headers as Record<string, string>) || {},
              body: msg.bodyBase64 ? Buffer.from(String(msg.bodyBase64), 'base64') : Buffer.alloc(0),
            });
            return;
          }
          if (msg.type === 'ws_data') {
            const clientWs = proxiedClients.get(String(msg.id || ''));
            if (clientWs && clientWs.readyState === WebSocket.OPEN) {
              const buf = Buffer.from(String(msg.dataBase64 || ''), 'base64');
              clientWs.send(msg.isBinary ? buf : buf.toString('utf-8'));
            }
            return;
          }
          if (msg.type === 'ws_close') {
            const id = String(msg.id || '');
            const clientWs = proxiedClients.get(id);
            if (clientWs) {
              clientWs.close(Number(msg.code || 1000), String(msg.reason || ''));
              proxiedClients.delete(id);
            }
          }
        } catch {
          // ignore malformed frames
        }
      });

      ws.on('close', () => {
        console.log(`[Relay] Host node "${check.nodeId}" disconnected`);
        if (activeHost?.ws === ws) activeHost = null;
        for (const [id, p] of pendingHttp.entries()) {
          clearTimeout(p.timer);
          p.reject(new Error('宿主机隧道已断开'));
          pendingHttp.delete(id);
        }
        for (const [id, cws] of proxiedClients.entries()) {
          cws.close(1013, 'Host offline');
          proxiedClients.delete(id);
        }
      });
    });
    return;
  }

  if (url.pathname === '/ws') {
    if (!activeHost || activeHost.ws.readyState !== WebSocket.OPEN) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
      return;
    }

    clientWss.handleUpgrade(req, socket, head, (clientWs) => {
      const wsId = crypto.randomUUID();
      proxiedClients.set(wsId, clientWs);

      activeHost!.ws.send(
        JSON.stringify({
          type: 'ws_open',
          id: wsId,
          path: req.url || '/ws',
          headers: {},
        }),
      );

      clientWs.on('message', (data, isBinary) => {
        if (!activeHost || activeHost.ws.readyState !== WebSocket.OPEN) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
        activeHost.ws.send(
          JSON.stringify({
            type: 'ws_data',
            id: wsId,
            dataBase64: buf.toString('base64'),
            isBinary,
          }),
        );
      });

      clientWs.on('close', (code, reason) => {
        proxiedClients.delete(wsId);
        if (activeHost && activeHost.ws.readyState === WebSocket.OPEN) {
          activeHost.ws.send(
            JSON.stringify({
              type: 'ws_close',
              id: wsId,
              code,
              reason: reason.toString('utf-8'),
            }),
          );
        }
      });
    });
    return;
  }

  socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
  socket.destroy();
});

server.listen(PORT, BIND_HOST, () => {
  console.log(`[Relay] AntiLink VPS Relay listening on http://${BIND_HOST}:${PORT}`);
  console.log(`[Relay] Waiting for signed outbound tunnel on /tunnel ...`);
});
