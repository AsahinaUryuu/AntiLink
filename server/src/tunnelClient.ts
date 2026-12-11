import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';
import { URL } from 'node:url';
import WebSocket from 'ws';
import { probeLocalProxy, type AppConfig } from './config.js';

export type TunnelState = 'disabled' | 'connecting' | 'connected' | 'reconnecting' | 'error';

interface TunnelHttpRequestMsg {
  type: 'http_req';
  id: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  bodyBase64?: string;
  clientIp?: string;
}

interface TunnelWsOpenMsg {
  type: 'ws_open';
  id: string;
  path: string;
  headers: Record<string, string>;
}

interface TunnelWsDataMsg {
  type: 'ws_data';
  id: string;
  dataBase64: string;
  isBinary?: boolean;
}

interface TunnelWsCloseMsg {
  type: 'ws_close';
  id: string;
  code?: number;
  reason?: string;
}

type InboundTunnelMsg =
  | TunnelHttpRequestMsg
  | TunnelWsOpenMsg
  | TunnelWsDataMsg
  | TunnelWsCloseMsg
  | { type: 'pong' };

/**
 * Minimal zero-dependency HTTP CONNECT agent for wss:// over an optional local HTTP proxy (e.g. AGY_PROXY).
 */
class HttpConnectTlsAgent extends https.Agent {
  private readonly proxyHost: string;
  private readonly proxyPort: number;
  private readonly targetIsTls: boolean;

  constructor(proxyUrl: string, targetIsTls: boolean) {
    super({ keepAlive: false });
    const parsed = new URL(proxyUrl);
    this.proxyHost = parsed.hostname;
    this.proxyPort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    this.targetIsTls = targetIsTls;
    if (!targetIsTls) {
      (this as unknown as { protocol: string }).protocol = 'http:';
    }
  }

  public createConnection(
    options: http.ClientRequestArgs,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const targetHost = options.hostname || options.host || '127.0.0.1';
    const targetPort = Number(options.port || (this.targetIsTls ? 443 : 80));

    const connectReq = http.request({
      host: this.proxyHost,
      port: this.proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: {
        Host: `${targetHost}:${targetPort}`,
      },
      timeout: 15_000,
    });

    connectReq.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        callback?.(new Error(`Proxy CONNECT rejected with HTTP ${res.statusCode}`), socket);
        return;
      }
      if (!this.targetIsTls) {
        callback?.(null, socket);
        return;
      }
      const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(targetHost);
      const tlsSocket = tls.connect({
        socket,
        host: targetHost,
        servername: isIp ? undefined : targetHost,
        rejectUnauthorized: true,
      });
      tlsSocket.once('secureConnect', () => callback?.(null, tlsSocket));
      tlsSocket.once('error', (err) => callback?.(err, tlsSocket));
    });

    connectReq.once('timeout', () => {
      connectReq.destroy(new Error('Proxy CONNECT timed out'));
    });

    connectReq.once('error', (err) => {
      callback?.(err, undefined as unknown as Duplex);
    });

    connectReq.end();
    return undefined;
  }
}

export class TunnelClient {
  private readonly config: AppConfig;
  private proxyUrl: string;
  private readonly onProxyChange?: (proxyUrl: string) => void;
  private ws: WebSocket | null = null;
  private state: TunnelState = 'disabled';
  private lastError = '';
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastPongAt = 0;
  private connecting = false;
  private stopped = false;
  private readonly localSockets = new Map<string, WebSocket>();

  constructor(config: AppConfig, detectedProxy = '', onProxyChange?: (proxyUrl: string) => void) {
    this.config = config;
    this.proxyUrl = config.agyProxy || detectedProxy;
    this.onProxyChange = onProxyChange;
    if (config.vpsRelayUrl && config.vpsTunnelSecret) {
      this.state = 'connecting';
    }
  }

  public getStatus(): { state: TunnelState; relayUrl: string; nodeId: string; lastError: string } {
    return {
      state: this.state,
      relayUrl: this.config.vpsRelayUrl ? this.config.vpsRelayUrl.replace(/\/\/.*@/, '//***@') : '',
      nodeId: this.config.vpsNodeId,
      lastError: this.lastError,
    };
  }

  public start(): void {
    if (!this.config.vpsRelayUrl || !this.config.vpsTunnelSecret) {
      this.state = 'disabled';
      return;
    }
    this.stopped = false;
    void this.connect();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const s of this.localSockets.values()) s.close();
    this.localSockets.clear();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.state = 'disabled';
  }

  private shouldUseProxy(targetUrl: string): boolean {
    if (!this.proxyUrl) return false;
    try {
      const u = new URL(targetUrl);
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1') {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.connecting) return;
    this.connecting = true;
    this.state = this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting';

    try {
      // Re-check optional proxy env before each attempt so proxy updates apply cleanly on reconnect.
      if (!this.config.agyProxy) {
        const probed = await probeLocalProxy();
        if (probed !== this.proxyUrl) {
          this.proxyUrl = probed;
          this.onProxyChange?.(probed);
          console.log(`[Tunnel] Proxy changed -> ${probed || 'direct'}`);
        }
      }
    } finally {
      this.connecting = false;
    }

    if (this.stopped) return;

    const ts = String(Math.floor(Date.now() / 1000));
    const sig = crypto
      .createHmac('sha256', this.config.vpsTunnelSecret)
      .update(`${this.config.vpsNodeId}:${ts}`)
      .digest('hex');

    const isTls = this.config.vpsRelayUrl.toLowerCase().startsWith('wss://');
    const useProxy = this.shouldUseProxy(this.config.vpsRelayUrl);

    const wsOptions: WebSocket.ClientOptions = {
      headers: {
        'x-node-id': this.config.vpsNodeId,
        'x-tunnel-timestamp': ts,
        'x-tunnel-signature': sig,
      },
      handshakeTimeout: 15_000,
    };

    if (useProxy) {
      wsOptions.agent = new HttpConnectTlsAgent(this.proxyUrl, isTls);
    }

    const ws = new WebSocket(this.config.vpsRelayUrl, wsOptions);
    this.ws = ws;

    ws.on('open', () => {
      this.state = 'connected';
      this.lastError = '';
      this.reconnectAttempt = 0;
      this.lastPongAt = Date.now();
      console.log(
        `[Tunnel] Connected to VPS relay (${this.config.vpsRelayUrl}) as node "${this.config.vpsNodeId}"${useProxy ? ` via ${this.proxyUrl}` : ''}`,
      );

      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (Date.now() - this.lastPongAt > 55_000) {
          console.warn('[Tunnel] Heartbeat timeout (>55s without pong), forcing reconnect...');
          ws.terminate();
          return;
        }
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      }, 20_000);
    });

    ws.on('message', (raw) => {
      this.lastPongAt = Date.now();
      try {
        const msg = JSON.parse(raw.toString('utf-8')) as InboundTunnelMsg;
        if (msg.type === 'pong') {
          return;
        }
        if (msg.type === 'http_req') {
          void this.handleHttpForward(msg);
        } else if (msg.type === 'ws_open') {
          this.handleWsOpen(msg);
        } else if (msg.type === 'ws_data') {
          const local = this.localSockets.get(msg.id);
          if (local && local.readyState === WebSocket.OPEN) {
            const buf = Buffer.from(msg.dataBase64, 'base64');
            local.send(msg.isBinary ? buf : buf.toString('utf-8'));
          }
        } else if (msg.type === 'ws_close') {
          const local = this.localSockets.get(msg.id);
          if (local) {
            local.close(msg.code || 1000, msg.reason || '');
            this.localSockets.delete(msg.id);
          }
        }
      } catch {
        // Ignore malformed tunnel frame
      }
    });

    ws.on('error', (err) => {
      this.lastError = err.message;
      this.state = 'error';
      console.error(`[Tunnel] Error: ${err.message}`);
    });

    ws.on('close', (code, reason) => {
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      for (const s of this.localSockets.values()) s.close();
      this.localSockets.clear();
      this.ws = null;
      if (this.stopped) return;

      this.lastError = `Disconnected (code ${code}${reason.length ? `: ${reason.toString()}` : ''})`;
      this.state = 'reconnecting';
      const delayMs = Math.min(16_000, 1000 * Math.pow(2, Math.min(this.reconnectAttempt, 4)));
      this.reconnectAttempt += 1;
      console.log(`[Tunnel] ${this.lastError}. Reconnecting in ${Math.round(delayMs / 1000)}s...`);
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        void this.connect();
      }, delayMs);
    });
  }

  private sendFrame(payload: object): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private async handleHttpForward(msg: TunnelHttpRequestMsg): Promise<void> {
    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(msg.headers || {})) {
      const lower = k.toLowerCase();
      if (['host', 'connection', 'content-length', 'transfer-encoding'].includes(lower)) continue;
      forwardHeaders[lower] = v;
    }
    forwardHeaders['x-via-vps-tunnel'] = '1';
    if (msg.clientIp) forwardHeaders['x-forwarded-for'] = msg.clientIp;

    const bodyBuf = msg.bodyBase64 ? Buffer.from(msg.bodyBase64, 'base64') : undefined;
    if (bodyBuf) forwardHeaders['content-length'] = String(bodyBuf.length);

    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: this.config.port,
          path: msg.path,
          method: msg.method,
          headers: forwardHeaders,
          timeout: 60_000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const respHeaders: Record<string, string> = {};
            for (const [hk, hv] of Object.entries(res.headers)) {
              if (hv === undefined) continue;
              respHeaders[hk] = Array.isArray(hv) ? hv.join(', ') : String(hv);
            }
            this.sendFrame({
              type: 'http_res',
              id: msg.id,
              status: res.statusCode || 500,
              headers: respHeaders,
              bodyBase64: Buffer.concat(chunks).toString('base64'),
            });
            resolve();
          });
        },
      );

      req.on('error', (err) => {
        this.sendFrame({
          type: 'http_res',
          id: msg.id,
          status: 502,
          headers: { 'content-type': 'application/json' },
          bodyBase64: Buffer.from(JSON.stringify({ error: `Host forward failed: ${err.message}` })).toString('base64'),
        });
        resolve();
      });

      if (bodyBuf && bodyBuf.length > 0) req.write(bodyBuf);
      req.end();
    });
  }

  private handleWsOpen(msg: TunnelWsOpenMsg): void {
    const localUrl = `ws://127.0.0.1:${this.config.port}${msg.path}`;
    const localWs = new WebSocket(localUrl, {
      headers: { 'x-via-vps-tunnel': '1' },
    });
    this.localSockets.set(msg.id, localWs);

    localWs.on('message', (data, isBinary) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
      this.sendFrame({
        type: 'ws_data',
        id: msg.id,
        dataBase64: buf.toString('base64'),
        isBinary,
      });
    });

    localWs.on('close', (code, reason) => {
      this.localSockets.delete(msg.id);
      this.sendFrame({
        type: 'ws_close',
        id: msg.id,
        code,
        reason: reason.toString('utf-8'),
      });
    });

    localWs.on('error', () => {
      this.localSockets.delete(msg.id);
      this.sendFrame({ type: 'ws_close', id: msg.id, code: 1011, reason: 'Local WS error' });
    });
  }
}
