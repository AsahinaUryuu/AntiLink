import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface DesktopSyncResult {
  ok: boolean;
  conversationId?: string;
  projectId?: string;
  title?: string;
  migrated?: boolean;
  reason?: string;
}

interface DesktopSyncPrefs {
  autoRefreshDesktop: boolean;
}

export class DesktopSyncService {
  private readonly scriptPath: string;
  private readonly refreshScriptPath: string;
  private readonly prefsPath: string;
  private readonly geminiRoot?: string;
  private prefs: DesktopSyncPrefs = { autoRefreshDesktop: true };
  private refreshInFlight: Promise<{ ok: boolean; refreshed: boolean; message: string }> | null = null;
  private autoRefreshTimer: NodeJS.Timeout | null = null;

  constructor(projectRoot: string, dataDir: string, geminiRoot?: string) {
    this.scriptPath = path.join(projectRoot, 'scripts', 'sync_desktop_conv.py');
    this.refreshScriptPath = path.join(projectRoot, 'scripts', 'refresh-desktop.ps1');
    this.prefsPath = path.join(dataDir, 'desktop-sync.json');
    this.geminiRoot = geminiRoot;
    this.loadPrefs();
  }

  private loadPrefs(): void {
    try {
      if (fs.existsSync(this.prefsPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.prefsPath, 'utf-8')) as Partial<DesktopSyncPrefs>;
        this.prefs = {
          autoRefreshDesktop: parsed.autoRefreshDesktop !== false,
        };
      }
    } catch {
      this.prefs = { autoRefreshDesktop: true };
    }
  }

  private savePrefs(): void {
    try {
      fs.mkdirSync(path.dirname(this.prefsPath), { recursive: true });
      fs.writeFileSync(this.prefsPath, JSON.stringify(this.prefs, null, 2));
    } catch {
      // ignore
    }
  }

  public getPrefs(): DesktopSyncPrefs {
    return { ...this.prefs };
  }

  public updatePrefs(patch: Partial<DesktopSyncPrefs>): DesktopSyncPrefs {
    if (typeof patch.autoRefreshDesktop === 'boolean') {
      this.prefs.autoRefreshDesktop = patch.autoRefreshDesktop;
    }
    this.savePrefs();
    return this.getPrefs();
  }

  public async syncConversation(params: {
    conversationId: string;
    workspacePath?: string;
    title?: string;
    projectId?: string;
    migrateFromCli?: boolean;
  }): Promise<DesktopSyncResult> {
    if (!params.conversationId || params.conversationId.startsWith('pending-')) {
      return { ok: false, reason: 'Invalid conversationId' };
    }
    if (!fs.existsSync(this.scriptPath)) {
      return { ok: false, reason: 'sync_desktop_conv.py missing' };
    }
    const args = ['-X', 'utf8', this.scriptPath];
    if (this.geminiRoot) {
      args.push('--gemini-root', this.geminiRoot);
    }
    args.push('sync', '--id', params.conversationId);
    if (params.workspacePath) args.push('--workspace', params.workspacePath);
    if (params.title) args.push('--title', params.title);
    if (params.projectId) args.push('--project-id', params.projectId);
    if (params.migrateFromCli) args.push('--migrate-from-cli');

    try {
      const { stdout } = await execFileAsync('python', args, { timeout: 15_000, windowsHide: true });
      return JSON.parse((stdout || '{}').trim()) as DesktopSyncResult;
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  public async resyncAll(): Promise<{ ok: boolean; syncedCount?: number; reason?: string }> {
    if (!fs.existsSync(this.scriptPath)) {
      return { ok: false, reason: 'sync_desktop_conv.py missing' };
    }
    const args = ['-X', 'utf8', this.scriptPath];
    if (this.geminiRoot) {
      args.push('--gemini-root', this.geminiRoot);
    }
    args.push('resync-all');
    try {
      const { stdout } = await execFileAsync('python', args, { timeout: 15_000, windowsHide: true });
      return JSON.parse((stdout || '{}').trim()) as { ok: boolean; syncedCount?: number; reason?: string };
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  public scheduleAutoRefreshIfIdle(isHostIdle: () => boolean): void {
    if (!this.prefs.autoRefreshDesktop) return;
    if (this.autoRefreshTimer) {
      clearTimeout(this.autoRefreshTimer);
    }
    this.autoRefreshTimer = setTimeout(() => {
      this.autoRefreshTimer = null;
      if (!this.prefs.autoRefreshDesktop || !isHostIdle()) return;
      void this.refreshDesktopApp({ force: false, launchIfClosed: false, minIdleSeconds: 20 });
    }, 3000);
    this.autoRefreshTimer.unref();
  }

  public async refreshDesktopApp(opts: {
    force?: boolean;
    launchIfClosed?: boolean;
    minIdleSeconds?: number;
  } = {}): Promise<{ ok: boolean; refreshed: boolean; message: string }> {
    if (this.refreshInFlight) return this.refreshInFlight;
    if (!fs.existsSync(this.refreshScriptPath)) {
      return { ok: false, refreshed: false, message: '未找到 refresh-desktop.ps1 脚本' };
    }
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.refreshScriptPath, '-Json', '-NoPause'];
    if (opts.force) args.push('-Force');
    if (opts.launchIfClosed) args.push('-LaunchIfClosed');
    if (opts.minIdleSeconds && opts.minIdleSeconds > 0) {
      args.push('-MinIdleSeconds', String(Math.floor(opts.minIdleSeconds)));
    }

    this.refreshInFlight = (async () => {
      try {
        const { stdout } = await execFileAsync('powershell.exe', args, { timeout: 35_000, windowsHide: true });
        const lines = (stdout || '').trim().split(/\r?\n/).filter(Boolean);
        const lastLine = lines[lines.length - 1] || '{}';
        return JSON.parse(lastLine) as { ok: boolean; refreshed: boolean; message: string };
      } catch (err) {
        return { ok: false, refreshed: false, message: `刷新 PC 桌面端失败: ${(err as Error).message}` };
      } finally {
        this.refreshInFlight = null;
      }
    })();

    return this.refreshInFlight;
  }
}
