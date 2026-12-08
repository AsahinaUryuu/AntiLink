import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import type { AgyEngine } from './agy.js';
import type { AccessTokenPayload, AuthService } from './auth.js';
import type { AppConfig } from './config.js';
import type { TelemetryService } from './telemetry.js';
import type { TunnelClient } from './tunnelClient.js';

export interface AuthedRequest extends Request {
  auth?: AccessTokenPayload;
}

function getClientIp(req: Request): string {
  const viaTunnel = req.headers['x-via-vps-tunnel'] === '1';
  const fwd = req.headers['x-forwarded-for'];
  if (viaTunnel && typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function isDirectLoopback(req: Request): boolean {
  if (req.headers['x-via-vps-tunnel'] === '1') return false;
  if (req.headers['x-forwarded-for']) return false;
  const addr = req.socket.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function listWindowsDrives(): string[] {
  if (process.platform !== 'win32') return ['/'];
  const drives: string[] = [];
  for (let code = 65; code <= 90; code++) {
    const drive = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(drive)) drives.push(drive);
    } catch {
      // ignore unready drives
    }
  }
  return drives;
}

function isPathAllowed(targetPath: string, allowedRoots: string[]): boolean {
  if (allowedRoots.length === 0) return true;
  const resolved = path.resolve(targetPath).toLowerCase();
  return allowedRoots.some((root) => {
    const normRoot = path.resolve(root).toLowerCase();
    return resolved === normRoot || resolved.startsWith(normRoot + path.sep);
  });
}

export function createApiRouter(deps: {
  config: AppConfig;
  auth: AuthService;
  telemetry: TelemetryService;
  agy: AgyEngine;
  tunnel: TunnelClient;
  broadcast: (event: string, payload: unknown) => void;
}): Router {
  const { config, auth, telemetry, agy, tunnel, broadcast } = deps;
  const router = Router();

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: '未登录或访问令牌缺失' });
      return;
    }
    const payload = auth.verifyAccessToken(token);
    if (!payload) {
      res.status(401).json({ error: '登录凭证无效或已过期，请刷新或重新登录' });
      return;
    }
    req.auth = payload;
    next();
  };

  // Public health endpoint (minimal non-sensitive info)
  router.get('/health', (req, res) => {
    res.json({
      ok: true,
      service: 'antilink-host',
      hostName: config.hostName,
      needsBootstrap: !auth.hasUsers(),
      canBootstrapHere: !auth.hasUsers() && config.allowLocalBootstrap && isDirectLoopback(req),
      tunnel: {
        state: tunnel.getStatus().state,
        nodeId: config.vpsNodeId,
      },
      time: new Date().toISOString(),
    });
  });

  // First-time local-only admin bootstrap (strictly blocked via VPS/LAN)
  router.post('/auth/bootstrap', (req, res) => {
    if (!config.allowLocalBootstrap || !isDirectLoopback(req)) {
      res.status(403).json({ error: '出于安全限制，首次初始化账号仅允许在本机 127.0.0.1 或命令行 scripts/setup-account.ps1 中执行' });
      return;
    }
    if (auth.hasUsers()) {
      res.status(403).json({ error: '管理员账号已初始化，请直接登录' });
      return;
    }
    try {
      const { username, password, displayName } = req.body || {};
      const user = auth.createUser(String(username || ''), String(password || ''), String(displayName || ''));
      const loginResult = auth.login({
        username: user.username,
        password: String(password || ''),
        deviceName: String(req.body?.deviceName || '本机初始化'),
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || ''),
      });
      res.status(201).json(loginResult);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Login with brute-force protection & optional 2FA TOTP
  router.post('/auth/login', (req, res) => {
    if (!auth.hasUsers()) {
      res.status(403).json({
        error: '宿主机尚未初始化管理员账号，请先在电脑运行 scripts/setup-account.ps1',
        code: 'NEEDS_BOOTSTRAP',
      });
      return;
    }
    try {
      const { username, password, totpCode, deviceName } = req.body || {};
      const result = auth.login({
        username: String(username || ''),
        password: String(password || ''),
        totpCode: totpCode ? String(totpCode) : undefined,
        deviceName: deviceName ? String(deviceName) : undefined,
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || ''),
      });
      res.json(result);
    } catch (err) {
      const e = err as Error & { statusCode?: number; code?: string };
      res.status(e.statusCode || 401).json({ error: e.message, code: e.code });
    }
  });

  // Refresh token rotation
  router.post('/auth/refresh', (req, res) => {
    try {
      const refreshToken = String(req.body?.refreshToken || '');
      if (!refreshToken) {
        res.status(400).json({ error: '缺少 refreshToken' });
        return;
      }
      const result = auth.refresh(refreshToken, getClientIp(req));
      res.json(result);
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      res.status(e.statusCode || 401).json({ error: e.message });
    }
  });

  router.post('/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    if (req.auth) {
      auth.revokeSession(req.auth.sub, req.auth.sid);
    }
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const user = auth.getUserById(req.auth!.sub);
    if (!user) {
      res.status(404).json({ error: '用户不存在' });
      return;
    }
    res.json({
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      totpEnabled: user.totpEnabled,
      sessionId: req.auth!.sid,
    });
  });

  router.patch('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    try {
      const user = auth.updateDisplayName(req.auth!.sub, String(req.body?.displayName || ''));
      res.json({
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        totpEnabled: user.totpEnabled,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/auth/change-password', requireAuth, (req: AuthedRequest, res) => {
    try {
      const { currentPassword, newPassword } = req.body || {};
      auth.changePassword(req.auth!.sub, String(currentPassword || ''), String(newPassword || ''), req.auth!.sid);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/auth/totp/setup', requireAuth, (req: AuthedRequest, res) => {
    try {
      const result = auth.beginTotpSetup(req.auth!.sub);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/auth/totp/confirm', requireAuth, (req: AuthedRequest, res) => {
    try {
      auth.confirmTotpSetup(req.auth!.sub, String(req.body?.code || ''));
      res.json({ ok: true, totpEnabled: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/auth/totp/disable', requireAuth, (req: AuthedRequest, res) => {
    try {
      auth.disableTotp(req.auth!.sub, String(req.body?.password || ''));
      res.json({ ok: true, totpEnabled: false });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/auth/sessions', requireAuth, (req: AuthedRequest, res) => {
    res.json({ sessions: auth.listSessions(req.auth!.sub, req.auth!.sid) });
  });

  router.delete('/auth/sessions/:sessionId', requireAuth, (req: AuthedRequest, res) => {
    const ok = auth.revokeSession(req.auth!.sub, String(req.params.sessionId));
    if (!ok) {
      res.status(404).json({ error: '会话不存在' });
      return;
    }
    res.json({ ok: true });
  });

  // Dashboard Telemetry + Quota + Active Runs
  router.get('/dashboard', requireAuth, async (req, res) => {
    const forceUsage = req.query.refresh === '1';
    const [usage, telemetryStats] = await Promise.all([
      agy.getUsage(forceUsage),
      Promise.resolve(telemetry.computeTelemetry()),
    ]);
    const runStats = agy.getActiveRunStats();
    res.json({
      host: {
        name: config.hostName,
        hostname: os.hostname(),
        platform: process.platform,
        defaultWorkspace: config.defaultWorkspace,
        online: true,
        tunnel: tunnel.getStatus(),
      },
      telemetry: telemetryStats,
      usage,
      runs: runStats,
      unreadTotal: telemetry.getTotalUnread(),
    });
  });

  router.get('/models', requireAuth, async (req, res) => {
    const models = await agy.listModels(req.query.refresh === '1');
    res.json({ models });
  });

  router.get('/usage', requireAuth, async (req, res) => {
    const usage = await agy.getUsage(req.query.refresh === '1');
    res.json({ usage });
  });

  // Conversations List & Detail (with Antigravity-style project groups)
  router.get('/conversations', requireAuth, async (req, res) => {
    const limit = Math.min(300, Math.max(10, Number(req.query.limit || 200)));
    const runningIds = agy.getRunningConversationIds();
    const [conversations, usage] = await Promise.all([
      telemetry.listConversations(runningIds, limit),
      agy.getUsage(false),
    ]);
    const projects = telemetry.buildProjectGroups(conversations);
    res.json({
      conversations,
      projects,
      usage,
      runs: agy.getActiveRunStats(),
      unreadTotal: telemetry.getTotalUnread(),
    });
  });

  router.get('/conversations/:id', requireAuth, async (req, res) => {
    const id = String(req.params.id);
    const runningIds = agy.getRunningConversationIds();
    const detail = await telemetry.getConversationDetail(id, runningIds);
    if (!detail) {
      res.status(404).json({ error: '未找到该对话记录' });
      return;
    }
    // Check if there is an active run for this conversation
    const activeRun = agy.getActiveRunStats().activeRuns.find((r) => r.conversationId === id);
    res.json({
      ...detail,
      activeRunId: activeRun?.runId || null,
      activeRunEvents: activeRun ? agy.getRunEventsSince(activeRun.runId, 0) : [],
    });
  });

  router.patch('/conversations/:id', requireAuth, (req, res) => {
    const id = String(req.params.id);
    const { title, pinned, archived, workspacePath, markRead, unreadCount, model, effort } = req.body || {};
    const patch: Record<string, unknown> = {};
    if (typeof title === 'string') patch.title = title.trim().slice(0, 80);
    if (typeof pinned === 'boolean') patch.pinned = pinned;
    if (typeof archived === 'boolean') {
      patch.archived = archived;
      if (archived) {
        patch.pinned = false;
        patch.unreadCount = 0;
      }
    }
    if (typeof workspacePath === 'string') patch.workspacePath = workspacePath.trim();
    if (typeof model === 'string') patch.model = model.trim();
    if (typeof effort === 'string') patch.effort = effort.trim();
    if (typeof unreadCount === 'number' && Number.isFinite(unreadCount)) {
      patch.unreadCount = Math.max(0, Math.floor(unreadCount));
    }
    if (markRead === true) {
      telemetry.markConversationRead(id);
    }
    const meta = Object.keys(patch).length > 0 ? telemetry.updateSessionMeta(id, patch) : telemetry.getSessionMeta(id);
    broadcast('conversation_updated', { conversationId: id, unreadTotal: telemetry.getTotalUnread() });
    res.json({ ok: true, meta });
  });

  router.delete('/conversations/:id', requireAuth, (req, res) => {
    const id = String(req.params.id);
    const purgeLocal = req.query.purgeLocal === '1';
    // Abort any active run for this conversation first
    const active = agy.getActiveRunStats().activeRuns.find((r) => r.conversationId === id);
    if (active) agy.abortRun(active.runId);

    const result = telemetry.deleteConversation(id, purgeLocal);
    broadcast('conversation_updated', { conversationId: id, deleted: true, unreadTotal: telemetry.getTotalUnread() });
    res.json({ ok: true, ...result });
  });

  // Start new conversation or send message to existing conversation
  router.post('/conversations/:id/messages', requireAuth, async (req, res) => {
    try {
      const rawId = String(req.params.id);
      const isNew = rawId === 'new';
      const prompt = String(req.body?.prompt || '').trim();
      if (!prompt) {
        res.status(400).json({ error: '消息内容不能为空' });
        return;
      }

      const model = String(req.body?.model || 'gemini-4-neon-high').trim();
      const effort = String(req.body?.effort || '').trim();
      const mode = (['auto', 'accept-edits', 'plan'].includes(req.body?.mode) ? req.body.mode : 'auto') as
        | 'auto'
        | 'accept-edits'
        | 'plan';
      const workspacePath = String(req.body?.workspacePath || config.defaultWorkspace).trim();

      if (workspacePath && !isPathAllowed(workspacePath, config.allowedRoots)) {
        res.status(403).json({ error: '所选目录不在允许访问的工作区范围内' });
        return;
      }

      let targetConversationId: string | undefined;
      let canResumeCli = false;
      let finalPrompt = prompt;

      if (!isNew) {
        const meta = telemetry.getSessionMeta(rawId);
        const found = telemetry.findTranscriptFile(rawId);
        if (found?.source === 'cli') {
          targetConversationId = rawId;
          canResumeCli = true;
        } else if (meta.linkedCliConversationId) {
          targetConversationId = meta.linkedCliConversationId;
          canResumeCli = true;
        } else if (found?.source === 'desktop') {
          // Desktop session cannot be resumed directly by agy CLI; start a linked CLI continuation with brief context
          const detail = await telemetry.getConversationDetail(rawId, agy.getRunningConversationIds());
          const tail = (detail?.messages || [])
            .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content))
            .slice(-4)
            .map((m) => `${m.role === 'user' ? '用户' : 'Antigravity'}: ${m.content.slice(0, 350)}`)
            .join('\n');
          finalPrompt = tail
            ? `以下是桌面端原会话「${detail?.summary.title || rawId}」的最近上下文，请在其基础上继续：\n${tail}\n\n最新指令：\n${prompt}`
            : prompt;
        }
      }

      const run = agy.startRun({
        prompt: finalPrompt,
        conversationId: targetConversationId,
        canResumeCli,
        model,
        effort,
        mode,
        workspacePath,
      });

      const onInit = (evt: { runId: string; type: string; conversationId: string }) => {
        if (evt.runId !== run.runId || evt.type !== 'init') return;
        agy.off('run_event', onInit);
        telemetry.updateSessionMeta(evt.conversationId, {
          source: 'cli',
          workspacePath,
          model,
          effort,
          title:
            telemetry.getSessionMeta(evt.conversationId).title ||
            prompt.replace(/\s+/g, ' ').slice(0, 36),
        });
        if (!isNew && rawId !== evt.conversationId) {
          telemetry.updateSessionMeta(rawId, { linkedCliConversationId: evt.conversationId });
        }
      };
      agy.on('run_event', onInit);

      res.status(202).json({
        runId: run.runId,
        conversationId: run.conversationId,
        model: run.model,
        effort: run.effort,
        mode: run.mode,
        workspacePath: run.workspacePath,
        startedAt: run.startedAt,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/runs/:runId/abort', requireAuth, (req, res) => {
    const ok = agy.abortRun(String(req.params.runId));
    if (!ok) {
      res.status(404).json({ error: '任务不存在或已结束' });
      return;
    }
    res.json({ ok: true });
  });

  // Catch-up replay endpoint to guarantee zero swallowed messages across network reconnects
  router.get('/runs/:runId/events', requireAuth, (req, res) => {
    const runId = String(req.params.runId);
    const afterSeq = Number(req.query.afterSeq || 0);
    const run = agy.getRun(runId);
    if (!run) {
      res.status(404).json({ error: '未找到运行记录' });
      return;
    }
    res.json({
      runId: run.runId,
      conversationId: run.conversationId,
      status: run.status,
      events: agy.getRunEventsSince(runId, afterSeq),
    });
  });

  // Host workspace browser
  router.get('/workspaces', requireAuth, async (req, res) => {
    const dirParam = typeof req.query.dir === 'string' ? req.query.dir.trim() : '';
    const recentConvs = await telemetry.listConversations(agy.getRunningConversationIds(), 30);
    const recentPaths = Array.from(
      new Set([config.defaultWorkspace, ...recentConvs.map((c) => c.workspacePath)].filter((p) => p && fs.existsSync(p))),
    ).slice(0, 10);

    if (!dirParam) {
      const defaultDir = fs.existsSync(config.defaultWorkspace) ? config.defaultWorkspace : os.homedir();
      const entries = listDirectoryFolders(defaultDir, config.allowedRoots);
      res.json({
        currentDir: defaultDir,
        parentDir: path.dirname(defaultDir) !== defaultDir ? path.dirname(defaultDir) : '',
        drives: listWindowsDrives(),
        recent: recentPaths,
        folders: entries,
      });
      return;
    }

    if (dirParam === '__ROOTS__') {
      res.json({
        currentDir: '',
        parentDir: '',
        drives: listWindowsDrives(),
        recent: recentPaths,
        folders: listWindowsDrives().map((d) => ({ name: d, path: d })),
      });
      return;
    }

    const resolved = path.resolve(dirParam);
    if (!isPathAllowed(resolved, config.allowedRoots)) {
      res.status(403).json({ error: '该目录不在允许访问的范围内' });
      return;
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      res.status(404).json({ error: '目录不存在' });
      return;
    }

    res.json({
      currentDir: resolved,
      parentDir: path.dirname(resolved) !== resolved ? path.dirname(resolved) : '__ROOTS__',
      drives: listWindowsDrives(),
      recent: recentPaths,
      folders: listDirectoryFolders(resolved, config.allowedRoots),
    });
  });

  return router;
}

function listDirectoryFolders(dir: string, allowedRoots: string[]): Array<{ name: string; path: string }> {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('$') && d.name !== 'System Volume Information')
      .map((d) => ({ name: d.name, path: path.join(dir, d.name) }))
      .filter((item) => isPathAllowed(item.path, allowedRoots))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
      .slice(0, 120);
  } catch {
    return [];
  }
}
