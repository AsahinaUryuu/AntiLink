import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type AppDataDirName = 'antigravity' | 'antigravity-cli';

export interface TurnSnapshotMeta {
  conversationId: string;
  appDataDir?: AppDataDirName;
  wasNew: boolean;
  linkedFromDesktopId?: string;
  capturedAt: string;
  lastPrompt: string;
  hasDb: boolean;
  hasWal: boolean;
  hasShm: boolean;
  hasTranscript: boolean;
  hasTranscriptFull: boolean;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{6,80}$/;
const MAX_DB_SNAPSHOT_BYTES = 100 * 1024 * 1024; // 100 MB safety cap
const MAX_SAVED_SNAPSHOTS = 24;

function sleepSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // brief synchronous backoff only used for rare Windows file-handle release
  }
}

function copyFileWithRetry(src: string, dst: string, retries = 8): void {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      fs.copyFileSync(src, dst);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
        sleepSync(60 + i * 40);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function removeFileWithRetry(target: string, retries = 8): void {
  if (!fs.existsSync(target)) return;
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      fs.rmSync(target, { force: true });
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
        sleepSync(60 + i * 40);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export class TurnSnapshotManager {
  private readonly rootDir: string;
  private readonly geminiRoot: string;
  private readonly overrideCliRoot?: string;

  constructor(dataDir: string, overrideCliRoot?: string) {
    this.rootDir = path.join(dataDir, 'turn-snapshots');
    this.geminiRoot = path.join(os.homedir(), '.gemini');
    this.overrideCliRoot = overrideCliRoot;
  }

  private resolveAppDataRoot(appDataDir: AppDataDirName = 'antigravity-cli'): string {
    if (this.overrideCliRoot) return this.overrideCliRoot;
    return path.join(this.geminiRoot, appDataDir);
  }

  private getCliPaths(conversationId: string, appDataDir: AppDataDirName = 'antigravity-cli') {
    const baseRoot = this.resolveAppDataRoot(appDataDir);
    const convDir = path.join(baseRoot, 'conversations');
    const brainDir = path.join(baseRoot, 'brain', conversationId);
    const logsDir = path.join(brainDir, '.system_generated', 'logs');
    return {
      dbPath: path.join(convDir, `${conversationId}.db`),
      walPath: path.join(convDir, `${conversationId}.db-wal`),
      shmPath: path.join(convDir, `${conversationId}.db-shm`),
      brainDir,
      logsDir,
      transcriptPath: path.join(logsDir, 'transcript.jsonl'),
      transcriptFullPath: path.join(logsDir, 'transcript_full.jsonl'),
    };
  }

  private getSnapDir(conversationId: string): string {
    return path.join(this.rootDir, conversationId);
  }

  private readMeta(conversationId: string): TurnSnapshotMeta | null {
    if (!VALID_ID_RE.test(conversationId)) return null;
    const metaPath = path.join(this.getSnapDir(conversationId), 'meta.json');
    try {
      if (!fs.existsSync(metaPath)) return null;
      return JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as TurnSnapshotMeta;
    } catch {
      return null;
    }
  }

  public getSnapshotMeta(conversationId: string): TurnSnapshotMeta | null {
    return this.readMeta(conversationId);
  }

  public hasSnapshot(conversationId: string): boolean {
    const meta = this.readMeta(conversationId);
    if (!meta) return false;
    if (meta.wasNew) return true;
    const snapDir = this.getSnapDir(conversationId);
    return meta.hasDb && fs.existsSync(path.join(snapDir, 'conversation.db'));
  }

  /**
   * Capture the pre-turn state of an existing conversation (desktop `antigravity` or legacy `antigravity-cli`).
   */
  public captureExisting(
    conversationId: string,
    prompt: string,
    appDataDir: AppDataDirName = 'antigravity-cli',
  ): boolean {
    if (!VALID_ID_RE.test(conversationId)) return false;
    const paths = this.getCliPaths(conversationId, appDataDir);
    if (!fs.existsSync(paths.dbPath)) return false;

    try {
      const dbStat = fs.statSync(paths.dbPath);
      if (dbStat.size > MAX_DB_SNAPSHOT_BYTES) return false;

      const snapDir = this.getSnapDir(conversationId);
      const tmpDir = `${snapDir}.tmp-${Date.now()}`;
      fs.mkdirSync(tmpDir, { recursive: true });

      copyFileWithRetry(paths.dbPath, path.join(tmpDir, 'conversation.db'));

      let hasWal = false;
      if (fs.existsSync(paths.walPath) && fs.statSync(paths.walPath).size > 0) {
        copyFileWithRetry(paths.walPath, path.join(tmpDir, 'conversation.db-wal'));
        hasWal = true;
      }

      let hasShm = false;
      if (hasWal && fs.existsSync(paths.shmPath)) {
        copyFileWithRetry(paths.shmPath, path.join(tmpDir, 'conversation.db-shm'));
        hasShm = true;
      }

      let hasTranscript = false;
      if (fs.existsSync(paths.transcriptPath)) {
        copyFileWithRetry(paths.transcriptPath, path.join(tmpDir, 'transcript.jsonl'));
        hasTranscript = true;
      }

      let hasTranscriptFull = false;
      if (fs.existsSync(paths.transcriptFullPath)) {
        copyFileWithRetry(paths.transcriptFullPath, path.join(tmpDir, 'transcript_full.jsonl'));
        hasTranscriptFull = true;
      }

      const meta: TurnSnapshotMeta = {
        conversationId,
        appDataDir,
        wasNew: false,
        capturedAt: new Date().toISOString(),
        lastPrompt: prompt,
        hasDb: true,
        hasWal,
        hasShm,
        hasTranscript,
        hasTranscriptFull,
      };
      fs.writeFileSync(path.join(tmpDir, 'meta.json'), JSON.stringify(meta, null, 2));

      if (fs.existsSync(snapDir)) {
        fs.rmSync(snapDir, { recursive: true, force: true });
      }
      fs.renameSync(tmpDir, snapDir);
      this.pruneOldSnapshots();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Mark a newly created conversation (first turn) so editing & resending can cleanly replace it.
   */
  public recordNewConversation(
    conversationId: string,
    prompt: string,
    linkedFromDesktopId?: string,
    appDataDir: AppDataDirName = 'antigravity',
  ): void {
    if (!VALID_ID_RE.test(conversationId)) return;
    try {
      const snapDir = this.getSnapDir(conversationId);
      fs.mkdirSync(snapDir, { recursive: true });
      const meta: TurnSnapshotMeta = {
        conversationId,
        appDataDir,
        wasNew: true,
        linkedFromDesktopId,
        capturedAt: new Date().toISOString(),
        lastPrompt: prompt,
        hasDb: false,
        hasWal: false,
        hasShm: false,
        hasTranscript: false,
        hasTranscriptFull: false,
      };
      fs.writeFileSync(path.join(snapDir, 'meta.json'), JSON.stringify(meta, null, 2));
      this.pruneOldSnapshots();
    } catch {
      // ignore non-critical snapshot errors
    }
  }

  /**
   * Roll back the last turn for `conversationId`.
   */
  public restoreLastTurn(
    conversationId: string,
    nextPrompt?: string,
  ): {
    ok: boolean;
    wasNew: boolean;
    appDataDir?: AppDataDirName;
    linkedFromDesktopId?: string;
    restoredTranscriptPath?: string;
    reason?: string;
  } {
    const meta = this.readMeta(conversationId);
    if (!meta) {
      return { ok: false, wasNew: false, reason: '未找到上一轮的回滚快照' };
    }

    const appDataDir: AppDataDirName = meta.appDataDir || 'antigravity-cli';
    const paths = this.getCliPaths(conversationId, appDataDir);
    const snapDir = this.getSnapDir(conversationId);

    if (meta.wasNew) {
      try {
        removeFileWithRetry(paths.walPath);
        removeFileWithRetry(paths.shmPath);
        removeFileWithRetry(paths.dbPath);
        if (fs.existsSync(paths.brainDir)) {
          fs.rmSync(paths.brainDir, { recursive: true, force: true });
        }
        this.clearSnapshot(conversationId);
        return {
          ok: true,
          wasNew: true,
          appDataDir,
          linkedFromDesktopId: meta.linkedFromDesktopId,
          restoredTranscriptPath: paths.transcriptPath,
        };
      } catch (err) {
        return {
          ok: false,
          wasNew: true,
          appDataDir,
          reason: `清理中止会话失败: ${(err as Error).message}`,
        };
      }
    }

    const snapDb = path.join(snapDir, 'conversation.db');
    if (!meta.hasDb || !fs.existsSync(snapDb)) {
      return { ok: false, wasNew: false, reason: '快照文件已缺失，无法回滚' };
    }

    try {
      // Remove any WAL/SHM created by the aborted/completed turn before restoring the DB
      removeFileWithRetry(paths.walPath);
      removeFileWithRetry(paths.shmPath);
      copyFileWithRetry(snapDb, paths.dbPath);

      const snapWal = path.join(snapDir, 'conversation.db-wal');
      if (meta.hasWal && fs.existsSync(snapWal)) {
        copyFileWithRetry(snapWal, paths.walPath);
      }
      const snapShm = path.join(snapDir, 'conversation.db-shm');
      if (meta.hasShm && fs.existsSync(snapShm)) {
        copyFileWithRetry(snapShm, paths.shmPath);
      }

      const snapTranscript = path.join(snapDir, 'transcript.jsonl');
      if (meta.hasTranscript && fs.existsSync(snapTranscript)) {
        copyFileWithRetry(snapTranscript, paths.transcriptPath);
      } else {
        removeFileWithRetry(paths.transcriptPath);
      }

      const snapTranscriptFull = path.join(snapDir, 'transcript_full.jsonl');
      if (meta.hasTranscriptFull && fs.existsSync(snapTranscriptFull)) {
        copyFileWithRetry(snapTranscriptFull, paths.transcriptFullPath);
      } else {
        removeFileWithRetry(paths.transcriptFullPath);
      }

      // Keep the pre-turn snapshot intact so user can edit & resend repeatedly if needed
      if (nextPrompt !== undefined) {
        const updated: TurnSnapshotMeta = {
          ...meta,
          lastPrompt: nextPrompt,
          capturedAt: new Date().toISOString(),
        };
        fs.writeFileSync(path.join(snapDir, 'meta.json'), JSON.stringify(updated, null, 2));
      }

      return {
        ok: true,
        wasNew: false,
        appDataDir,
        restoredTranscriptPath: paths.transcriptPath,
      };
    } catch (err) {
      return {
        ok: false,
        wasNew: false,
        reason: `恢复上一轮快照失败: ${(err as Error).message}`,
      };
    }
  }

  public clearSnapshot(conversationId: string): void {
    if (!VALID_ID_RE.test(conversationId)) return;
    const snapDir = this.getSnapDir(conversationId);
    try {
      if (fs.existsSync(snapDir)) {
        fs.rmSync(snapDir, { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  }

  private pruneOldSnapshots(): void {
    try {
      if (!fs.existsSync(this.rootDir)) return;
      const dirs = fs
        .readdirSync(this.rootDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.includes('.tmp-'))
        .map((d) => {
          const full = path.join(this.rootDir, d.name);
          let mtime = 0;
          try {
            mtime = fs.statSync(path.join(full, 'meta.json')).mtimeMs;
          } catch {
            try {
              mtime = fs.statSync(full).mtimeMs;
            } catch {
              mtime = 0;
            }
          }
          return { full, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime);

      for (const old of dirs.slice(MAX_SAVED_SNAPSHOTS)) {
        try {
          fs.rmSync(old.full, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }
}
