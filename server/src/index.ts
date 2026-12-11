import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { WebSocket, WebSocketServer } from 'ws';
import { AgyEngine, type RunEvent } from './agy.js';
import { AuthService } from './auth.js';
import { loadConfig, probeLocalProxy } from './config.js';
import { DesktopSyncService } from './desktopSync.js';
import { FileService } from './fileService.js';
import { createApiRouter } from './routes.js';
import { cleanUserContent, TelemetryService } from './telemetry.js';
import { TunnelClient } from './tunnelClient.js';
import { TurnSnapshotManager } from './turnSnapshot.js';

interface AuthedSocket extends WebSocket {
  userId?: string;
  sessionId?: string;
  activeConversationId?: string;
  isAlive?: boolean;
}

async function main() {
  const config = loadConfig();
  const detectedProxy = await probeLocalProxy();

  const auth = new AuthService(config.dataDir, config.jwtSecret);
  const telemetry = new TelemetryService(config.dataDir);
  const snapshots = new TurnSnapshotManager(config.dataDir);
  const files = new FileService(config.dataDir, config.jwtSecret);
  const projectRoot = fs.existsSync(path.join(process.cwd(), 'scripts'))
    ? process.cwd()
    : path.resolve(process.cwd(), '..');
  const desktopSync = new DesktopSyncService(projectRoot, config.dataDir);
  const agy = new AgyEngine(config, detectedProxy);
  const tunnel = new TunnelClient(config, detectedProxy, (proxy) => agy.setProxyUrl(proxy));

  const app = express();
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(
    cors({
      origin: true,
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Device-Name'],
    }),
  );
  app.use(express.json({ limit: '5mb' }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<AuthedSocket>();

  const broadcast = (event: string, payload: unknown) => {
    const frame = JSON.stringify({ event, data: payload, ts: Date.now() });
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(frame);
      }
    }
  };

  agy.on('run_event', (evt: RunEvent) => {
    broadcast('run_event', evt);
  });

  agy.on('session_title', (info: { conversationId: string; title: string }) => {
    if (!info?.conversationId || !info?.title) return;
    const existing = telemetry.getSessionMeta(info.conversationId);
    if (existing.titleManual) return;
    telemetry.updateSessionMeta(info.conversationId, { title: info.title.slice(0, 80) });
    broadcast('conversation_updated', {
      conversationId: info.conversationId,
      unreadTotal: telemetry.getTotalUnread(),
    });
  });

  agy.on('run_finished', (run) => {
    if (run.conversationId && !run.conversationId.startsWith('pending-')) {
      telemetry.invalidateConversationCache(run.conversationId);
    }
    const anyViewing = Array.from(clients).some(
      (c) => c.readyState === WebSocket.OPEN && c.activeConversationId === run.conversationId,
    );
    if (!anyViewing && run.status !== 'aborted' && run.conversationId && !run.conversationId.startsWith('pending-')) {
      telemetry.incrementUnread(run.conversationId);
    }
    const meta = run.conversationId ? telemetry.getSessionMeta(run.conversationId) : {};
    const title = meta.title || cleanUserContent(run.prompt || '').replace(/\s+/g, ' ').slice(0, 32) || 'Antigravity 任务';
    const rawPreview =
      run.status === 'error'
        ? run.lastError || '任务执行出错'
        : run.lastTextPreview || '任务已完成，点击查看回复';
    const preview = rawPreview
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[#*`>\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);

    broadcast('run_finished', {
      runId: run.runId,
      conversationId: run.conversationId,
      status: run.status,
      title,
      preview,
      unreadTotal: telemetry.getTotalUnread(),
      runs: agy.getActiveRunStats(),
    });

    // Sync conversation metadata/project_id/proto to PC Desktop Antigravity store so it appears in Antigravity.exe!
    if (run.conversationId && !run.conversationId.startsWith('pending-') && run.status !== 'aborted') {
      const wsPath = meta.workspacePath !== undefined ? meta.workspacePath : run.workspacePath;
      void desktopSync
        .syncConversation({
          conversationId: run.conversationId,
          workspacePath: wsPath,
          title,
          migrateFromCli: run.appDataDir === 'antigravity-cli',
        })
        .then((syncRes) => {
          if (syncRes.ok) {
            if (syncRes.migrated) {
              telemetry.updateSessionMeta(run.conversationId, { source: 'desktop' });
            }
            telemetry.invalidateConversationCache(run.conversationId);
            desktopSync.scheduleAutoRefreshIfIdle(() => agy.getActiveRunStats().running === 0);
          }
        })
        .catch(() => {});
    }
  });

  app.use('/api', createApiRouter({ config, auth, telemetry, snapshots, files, desktopSync, agy, tunnel, broadcast }));

  // Serve built mobile web app if present
  const webDist = path.resolve(process.cwd(), '..', 'mobile-app', 'dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      const token = url.searchParams.get('token') || '';
      const payload = auth.verifyAccessToken(token);
      if (!payload) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws: AuthedSocket) => {
        ws.userId = payload.sub;
        ws.sessionId = payload.sid;
        ws.isAlive = true;
        clients.add(ws);

        ws.send(
          JSON.stringify({
            event: 'connected',
            data: {
              hostName: config.hostName,
              runs: agy.getActiveRunStats(),
              unreadTotal: telemetry.getTotalUnread(),
            },
            ts: Date.now(),
          }),
        );

        ws.on('pong', () => {
          ws.isAlive = true;
        });

        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(raw.toString('utf-8')) as { type?: string; conversationId?: string };
            if (msg.type === 'ping') {
              ws.send(JSON.stringify({ event: 'pong', ts: Date.now() }));
            } else if (msg.type === 'focus_conversation') {
              ws.activeConversationId = msg.conversationId || undefined;
              if (msg.conversationId) {
                telemetry.markConversationRead(msg.conversationId);
                broadcast('conversation_updated', {
                  conversationId: msg.conversationId,
                  unreadTotal: telemetry.getTotalUnread(),
                });
              }
            }
          } catch {
            // ignore
          }
        });

        ws.on('close', () => {
          clients.delete(ws);
        });
      });
    } catch {
      socket.destroy();
    }
  });

  // WebSocket liveness check
  const wsPingInterval = setInterval(() => {
    for (const ws of clients) {
      if (!ws.isAlive) {
        ws.terminate();
        clients.delete(ws);
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);
  wsPingInterval.unref();

  server.listen(config.port, config.host, () => {
    console.log('======================================================');
    console.log(`  AntiLink Host Server listening on http://${config.host}:${config.port}`);
    console.log(`  Host Name  : ${config.hostName}`);
    console.log(`  agy CLI    : ${config.agyBin}`);
    console.log(`  Proxy      : ${detectedProxy || 'direct'}`);
    console.log(`  Admin Ready: ${auth.hasUsers() ? 'YES' : 'NO (run scripts/setup-account.ps1 or open 127.0.0.1)'}`);
    console.log(`  VPS Tunnel : ${config.vpsRelayUrl ? config.vpsRelayUrl : 'disabled (LAN/local mode)'}`);
    console.log('======================================================');
    tunnel.start();
  });

  const shutdown = () => {
    console.log('\n[Host] Shutting down...');
    tunnel.stop();
    wss.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[Host] Fatal startup error:', err);
  process.exit(1);
});
