import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import type { AgyEngine } from './agy.js';
import type { AccessTokenPayload, AuthService } from './auth.js';
import type { AppConfig } from './config.js';
import type { DesktopSyncService } from './desktopSync.js';
import { getMimeType, isImageFile, isTextPreviewable, type FileService } from './fileService.js';
import type { TelemetryService } from './telemetry.js';
import { cleanUserContent, extractAttachmentsFromUserContent } from './telemetry.js';
import type { TunnelClient } from './tunnelClient.js';
import type { TurnSnapshotManager } from './turnSnapshot.js';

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
  snapshots: TurnSnapshotManager;
  files: FileService;
  desktopSync: DesktopSyncService;
  agy: AgyEngine;
  tunnel: TunnelClient;
  broadcast: (event: string, payload: unknown) => void;
}): Router {
  const { config, auth, telemetry, snapshots, files, desktopSync, agy, tunnel, broadcast } = deps;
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
    const meta = telemetry.getSessionMeta(id);
    // Enrich attachment metadata with fresh signed preview/download URLs
    const enrichedMessages = detail.messages.map((m) => {
      if (!m.attachments || m.attachments.length === 0) return m;
      return {
        ...m,
        attachments: m.attachments.map((att) => {
          if (att.path && fs.existsSync(att.path) && files.isFileReadable(att.path, config.allowedRoots)) {
            const urls = files.buildSignedFileUrls(att.path);
            return { ...att, ...urls };
          }
          return att;
        }),
      };
    });
    // Check if there is an active run for this conversation (or its linked CLI continuation)
    const activeRun = agy.getActiveRunForConversations([id, meta.linkedCliConversationId || '']);
    const activeRunAttachments = activeRun?.prompt
      ? extractAttachmentsFromUserContent(activeRun.prompt).map((att) => {
          if (att.path && fs.existsSync(att.path) && files.isFileReadable(att.path, config.allowedRoots)) {
            return { ...att, ...files.buildSignedFileUrls(att.path) };
          }
          return att;
        })
      : [];
    res.json({
      summary: detail.summary,
      messages: enrichedMessages,
      activeRunId: activeRun?.runId || null,
      activeRunPrompt: activeRun?.prompt ? cleanUserContent(activeRun.prompt) : null,
      activeRunAttachments: activeRunAttachments.length > 0 ? activeRunAttachments : undefined,
      activeRunStartedAt: activeRun?.startedAt || null,
      activeRunEvents: activeRun ? agy.getRunEventsSince(activeRun.runId, 0) : [],
      canRollbackLastTurn:
        snapshots.hasSnapshot(id) ||
        Boolean(meta.linkedCliConversationId && snapshots.hasSnapshot(meta.linkedCliConversationId)),
    });
  });

  router.patch('/conversations/:id', requireAuth, (req, res) => {
    const id = String(req.params.id);
    const { title, pinned, archived, workspacePath, markRead, unreadCount, model, effort } = req.body || {};
    const patch: Record<string, unknown> = {};
    if (typeof title === 'string') {
      patch.title = title.trim().slice(0, 80);
      patch.titleManual = true;
    }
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
    const meta = telemetry.getSessionMeta(id);
    // Abort any active run for this conversation first
    const active = agy.getActiveRunStats().activeRuns.find(
      (r) => r.conversationId === id || (meta.linkedCliConversationId && r.conversationId === meta.linkedCliConversationId),
    );
    if (active) agy.abortRun(active.runId);

    snapshots.clearSnapshot(id);
    if (meta.linkedCliConversationId) {
      snapshots.clearSnapshot(meta.linkedCliConversationId);
    }

    const result = telemetry.deleteConversation(id, purgeLocal);
    broadcast('conversation_updated', { conversationId: id, deleted: true, unreadTotal: telemetry.getTotalUnread() });
    res.json({ ok: true, ...result });
  });

  // Start new conversation or send message to existing conversation
  router.post('/conversations/:id/messages', requireAuth, async (req, res) => {
    try {
      const rawId = String(req.params.id);
      const isNew = rawId === 'new' || rawId.startsWith('pending-');
      const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
      const validAttachments: Array<{ name: string; path: string; mimeType: string; size: number }> = [];
      for (const att of rawAttachments.slice(0, 8)) {
        if (!att || typeof att !== 'object') continue;
        const p = typeof att.path === 'string' ? path.resolve(att.path.trim()) : '';
        if (!p || !fs.existsSync(p) || !files.isFileReadable(p, config.allowedRoots)) continue;
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        validAttachments.push({
          name: String(att.name || path.basename(p)).slice(0, 100),
          path: p,
          mimeType: String(att.mimeType || getMimeType(p)).slice(0, 80),
          size: st.size,
        });
      }

      const rawPrompt = String(req.body?.prompt || '').trim();
      const prompt = rawPrompt || (validAttachments.length > 0 ? '请查看并分析这些附件' : '');
      if (!prompt) {
        res.status(400).json({ error: '消息内容不能为空' });
        return;
      }

      const attachBlock =
        validAttachments.length > 0
          ? `<ANTILINK_ATTACHMENTS>\n${validAttachments
              .map((a) => `[${a.name}|${a.mimeType}|${a.size}] ${a.path}`)
              .join('\n')}\n</ANTILINK_ATTACHMENTS>\n`
          : '';
      const promptWithAttachments =
        validAttachments.length > 0
          ? `${attachBlock}（用户随本条指令上传了以上本地文件/图片，请先使用 read_file 工具查看对应路径后再回复）\n\n${prompt}`
          : prompt;

      const model = String(req.body?.model || 'gemini-4-neon-high').trim();
      const effort = String(req.body?.effort || '').trim();
      const mode = (['auto', 'accept-edits', 'plan'].includes(req.body?.mode) ? req.body.mode : 'auto') as
        | 'auto'
        | 'accept-edits'
        | 'plan';
      const hasExplicitWorkspace = typeof req.body?.workspacePath === 'string';
      const workspacePath = hasExplicitWorkspace
        ? String(req.body.workspacePath).trim()
        : config.defaultWorkspace;

      if (workspacePath && !isPathAllowed(workspacePath, config.allowedRoots)) {
        res.status(403).json({ error: '所选目录不在允许访问的工作区范围内' });
        return;
      }

      const replaceLastTurn = req.body?.replaceLastTurn === true;

      let targetConversationId: string | undefined;
      let canResumeCli = false;
      let appDataDir: 'antigravity' | 'antigravity-cli' = 'antigravity';
      let useAcp = true;
      let finalPrompt = promptWithAttachments;
      let rolledBack = false;
      let replacedConversationId: string | undefined;
      let preservedExistingSnapshot = false;

      if (!isNew) {
        const meta = telemetry.getSessionMeta(rawId);
        const store = telemetry.findConversationStore(rawId);

        if (replaceLastTurn) {
          const candidateIds = [rawId, meta.linkedCliConversationId || ''].filter(Boolean);
          // Ensure any still-running or exiting run on this conversation is terminated and closed first
          for (const active of agy.getActiveRunStats().activeRuns) {
            if (candidateIds.includes(active.conversationId)) {
              agy.abortRun(active.runId);
            }
          }
          await agy.waitForConversationIdle(candidateIds, 4500);
        }

        if (store === 'desktop' || meta.source === 'desktop') {
          // Directly resume PC Desktop Antigravity conversation in-place via official `agy acp --app-data-dir antigravity`!
          targetConversationId = rawId;
          canResumeCli = true;
          appDataDir = 'antigravity';
          useAcp = true;
        } else if (store === 'cli' || meta.source === 'cli' || snapshots.hasSnapshot(rawId)) {
          // Existing legacy CLI-only conversation stays on `antigravity-cli`
          targetConversationId = rawId;
          canResumeCli = true;
          appDataDir = snapshots.getSnapshotMeta(rawId)?.appDataDir || 'antigravity-cli';
          useAcp = appDataDir === 'antigravity';
        }

        if (replaceLastTurn && targetConversationId && canResumeCli) {
          const restored = snapshots.restoreLastTurn(targetConversationId, prompt);
          if (restored.ok) {
            rolledBack = true;
            if (restored.wasNew) {
              replacedConversationId = targetConversationId;
              telemetry.deleteConversation(targetConversationId, true);
              telemetry.invalidateConversationCache(targetConversationId);
              targetConversationId = undefined;
              canResumeCli = false;
              appDataDir = 'antigravity';
              useAcp = true;
              broadcast('conversation_updated', {
                conversationId: replacedConversationId,
                deleted: true,
                unreadTotal: telemetry.getTotalUnread(),
              });
            } else {
              telemetry.invalidateConversationCache(targetConversationId);
              preservedExistingSnapshot = true;
            }
          } else {
            // No pre-turn snapshot (e.g. older session created before snapshot support): send clean corrective instruction
            finalPrompt = `<ANTILINK_EDIT_NOTICE>用户已中止/撤销上一条指令并修改了内容，请忽略上一条旧指令，改按以下修改后的指令执行：</ANTILINK_EDIT_NOTICE>\n${promptWithAttachments}`;
          }
        }
      }

      // Capture pre-turn snapshot before spawning agy on an existing conversation
      if (canResumeCli && targetConversationId && !preservedExistingSnapshot) {
        snapshots.captureExisting(targetConversationId, prompt, appDataDir);
      }

      // For ACP mode, also pass uploaded images natively as multimodal image blocks for instant Turn-1 vision!
      const inlineImages: Array<{ mimeType: string; dataBase64: string }> = [];
      if (useAcp && validAttachments.length > 0) {
        for (const att of validAttachments) {
          if (att.mimeType.startsWith('image/') && att.size <= 2.5 * 1024 * 1024 && inlineImages.length < 4) {
            try {
              inlineImages.push({
                mimeType: att.mimeType,
                dataBase64: fs.readFileSync(att.path).toString('base64'),
              });
            } catch {
              // ignore; file path is still in prompt text as fallback
            }
          }
        }
      }

      const run = agy.startRun({
        prompt: finalPrompt,
        conversationId: targetConversationId,
        canResumeCli,
        appDataDir,
        useAcp,
        inlineImages: inlineImages.length > 0 ? inlineImages : undefined,
        model,
        effort,
        mode,
        workspacePath,
      });

      const wasCreatingNewSession = !canResumeCli;
      const targetSource: 'desktop' | 'cli' = appDataDir === 'antigravity' ? 'desktop' : 'cli';
      const onInit = (evt: { runId: string; type: string; conversationId: string }) => {
        if (evt.runId !== run.runId || evt.type !== 'init') return;
        cleanupListeners();
        if (wasCreatingNewSession && evt.conversationId && !evt.conversationId.startsWith('pending-')) {
          snapshots.recordNewConversation(evt.conversationId, prompt, undefined, appDataDir);
        }
        const existingMeta = telemetry.getSessionMeta(evt.conversationId);
        const metaPatch: Partial<import('./telemetry.js').SessionMetaOverride> = {
          source: targetSource,
          model,
          effort,
        };
        if (wasCreatingNewSession) {
          metaPatch.workspacePath = workspacePath;
          if (!existingMeta.title) {
            metaPatch.title = prompt.replace(/\s+/g, ' ').slice(0, 36);
          }
        } else if (hasExplicitWorkspace && existingMeta.workspacePath === undefined) {
          metaPatch.workspacePath = workspacePath;
        }
        telemetry.updateSessionMeta(evt.conversationId, metaPatch);
        broadcast('conversation_updated', {
          conversationId: evt.conversationId,
          unreadTotal: telemetry.getTotalUnread(),
          runs: agy.getActiveRunStats(),
        });
      };
      const onFinished = (finishedRun: { runId: string }) => {
        if (finishedRun.runId !== run.runId) return;
        cleanupListeners();
      };
      const cleanupListeners = () => {
        agy.off('run_event', onInit);
        agy.off('run_finished', onFinished);
      };
      agy.on('run_event', onInit);
      agy.on('run_finished', onFinished);

      res.status(202).json({
        runId: run.runId,
        conversationId: run.conversationId,
        model: run.model,
        effort: run.effort,
        mode: run.mode,
        workspacePath: run.workspacePath,
        startedAt: run.startedAt,
        rolledBack,
        replacedConversationId: replacedConversationId || null,
        canRollbackLastTurn: true,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/runs/:runId/abort', requireAuth, (req, res) => {
    const runId = String(req.params.runId);
    const run = agy.getRun(runId);
    const ok = agy.abortRun(runId);
    if (!ok) {
      res.status(404).json({ error: '任务不存在或已结束' });
      return;
    }
    res.json({
      ok: true,
      runId,
      conversationId: run?.conversationId || null,
    });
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

  // Fast chunked file / compressed image upload (works smoothly through 5MB VPS relay & CapacitorHttp)
  router.post('/files/upload-chunk', requireAuth, (req, res) => {
    try {
      const { uploadId, chunkIndex, totalChunks, filename, mimeType, dataBase64 } = req.body || {};
      const result = files.saveUploadChunk({
        uploadId: String(uploadId || ''),
        chunkIndex: Number(chunkIndex || 0),
        totalChunks: Number(totalChunks || 1),
        filename: String(filename || 'upload.bin'),
        mimeType: typeof mimeType === 'string' ? mimeType : undefined,
        dataBase64: String(dataBase64 || ''),
      });
      res.status(result.done ? 201 : 200).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Resolve a computer file path (from chat file chip or attachment), return metadata + signed preview/download URLs
  router.post('/files/sign', requireAuth, (req, res) => {
    const rawPath = String(req.body?.path || '').trim();
    const workspacePath = typeof req.body?.workspacePath === 'string' ? req.body.workspacePath.trim() : undefined;
    const resolved = files.resolveCandidateFilePath(rawPath, workspacePath);
    if (!resolved || !files.isFileReadable(resolved, config.allowedRoots)) {
      res.status(403).json({ error: '该文件路径不在允许访问的范围内' });
      return;
    }
    if (!fs.existsSync(resolved)) {
      res.status(404).json({ error: '电脑端未找到该文件' });
      return;
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      res.status(400).json({ error: '目标路径是文件夹而非文件' });
      return;
    }
    const mimeType = getMimeType(resolved);
    const isImg = isImageFile(resolved);
    const urls = files.buildSignedFileUrls(resolved);
    let textPreview: string | undefined;
    if (!isImg && isTextPreviewable(resolved) && stat.size <= 160 * 1024) {
      try {
        textPreview = fs.readFileSync(resolved, 'utf-8');
      } catch {
        // ignore binary/encoding failures
      }
    }
    res.json({
      exists: true,
      path: resolved,
      name: path.basename(resolved),
      size: stat.size,
      mimeType,
      isImage: isImg,
      mtime: new Date(stat.mtimeMs).toISOString(),
      ...urls,
      textPreview,
    });
  });

  // Serve signed image preview (cached WebP thumbnail by default) or full file download
  router.get('/files/content', async (req, res) => {
    const rawPath = String(req.query.path || '').trim();
    const exp = String(req.query.exp || '').trim();
    const sig = String(req.query.sig || '').trim();
    const mode = String(req.query.mode || 'thumb');
    const maxW = Number(req.query.maxW || 1280);
    const asDownload = req.query.download === '1';

    const resolved = path.resolve(rawPath);
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const authed = Boolean(bearer && auth.verifyAccessToken(bearer)) || files.verifyAccess('file', resolved, exp, sig);
    if (!authed) {
      res.status(401).json({ error: '文件访问链接已失效，请重新打开' });
      return;
    }
    if (!files.isFileReadable(resolved, config.allowedRoots) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: '文件不存在或无权访问' });
      return;
    }

    try {
      let servePath = resolved;
      let mime = getMimeType(resolved);
      if (mode === 'thumb' && !asDownload && isImageFile(resolved)) {
        const fast = await files.getFastImagePreview(resolved, maxW);
        servePath = fast.filePath;
        mime = fast.mimeType;
      }
      const stat = fs.statSync(servePath);
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'private, max-age=3600');
      if (asDownload) {
        const safeName = encodeURIComponent(path.basename(resolved));
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${safeName}`);
      }
      fs.createReadStream(servePath).pipe(res);
    } catch (err) {
      res.status(500).json({ error: `读取文件失败: ${(err as Error).message}` });
    }
  });

  // Latest compiled Android APK info + signed direct download (no QQ needed!)
  router.get('/app/apk-info', requireAuth, (_req, res) => {
    const info = files.getLatestApkInfo();
    res.json({
      available: info.available,
      filename: info.filename,
      size: info.size,
      updatedAt: info.updatedAt,
      downloadUrl: info.downloadUrl,
    });
  });

  router.get('/app/download-apk', (req, res) => {
    const info = files.getLatestApkInfo();
    if (!info.available) {
      res.status(404).json({ error: '电脑端尚未构建 AntiLink-debug.apk' });
      return;
    }
    const exp = String(req.query.exp || '').trim();
    const sig = String(req.query.sig || '').trim();
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const authed = Boolean(bearer && auth.verifyAccessToken(bearer)) || files.verifyAccess('apk', info.filePath, exp, sig);
    if (!authed) {
      res.status(401).json({ error: '下载链接已过期，请刷新后重试' });
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Length', String(info.size));
    res.setHeader('Content-Disposition', `attachment; filename="${info.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(info.filePath).pipe(res);
  });

  // PC Desktop Antigravity sync settings & on-demand UI refresh
  router.get('/desktop/sync-settings', requireAuth, (_req, res) => {
    res.json(desktopSync.getPrefs());
  });

  router.patch('/desktop/sync-settings', requireAuth, (req, res) => {
    const next = desktopSync.updatePrefs({
      autoRefreshDesktop:
        typeof req.body?.autoRefreshDesktop === 'boolean' ? req.body.autoRefreshDesktop : undefined,
    });
    res.json(next);
  });

  router.post('/desktop/refresh', requireAuth, async (req, res) => {
    const force = req.body?.force === true;
    await desktopSync.resyncAll();
    const result = await desktopSync.refreshDesktopApp({ force, launchIfClosed: true });
    res.status(result.ok ? 200 : 500).json(result);
  });

  // Graceful self-reload when idle (daemon_launcher.py automatically relaunches `node dist/index.js` in 3s)
  router.post('/host/reload', requireAuth, (_req, res) => {
    const running = agy.getActiveRunStats().running;
    res.status(202).json({
      ok: true,
      running,
      message:
        running > 0
          ? `当前有 ${running} 个任务运行中，全部结束后将自动平滑重启宿主机服务`
          : '将在 2 秒后平滑重启宿主机服务（约 5 秒内恢复在线）',
    });

    const waitAndExit = () => {
      if (agy.getActiveRunStats().running === 0) {
        setTimeout(() => {
          console.log('[Host] Graceful reload requested via API; exiting so daemon restarts fresh...');
          process.exit(0);
        }, 1500);
        return;
      }
      setTimeout(waitAndExit, 1500).unref();
    };
    setTimeout(waitAndExit, 400).unref();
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
