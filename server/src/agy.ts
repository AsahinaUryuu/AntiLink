import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { AppConfig } from './config.js';

const execFileAsync = promisify(execFile);

export interface EffortOption {
  key: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  label: string;
  slug: string;
}

export interface ModelFamily {
  id: string;
  name: string;
  provider: 'gemini' | 'claude' | 'orchestrator';
  efforts: EffortOption[];
  defaultSlug: string;
  defaultEffort: string;
}

export interface QuotaBucket {
  fiveHourRemaining: number | null;
  fiveHourResetAt: string | null;
  weeklyRemaining: number | null;
  weeklyResetAt: string | null;
}

export interface UsageSnapshot {
  gemini: QuotaBucket;
  claude: QuotaBucket;
  fetchedAt: string;
  raw?: string;
}

export interface RunEvent {
  seq: number;
  runId: string;
  conversationId: string;
  type: 'init' | 'text_delta' | 'thinking_delta' | 'tool_start' | 'tool_done' | 'usage' | 'done' | 'error';
  stepIndex?: number;
  text?: string;
  toolName?: string;
  toolParams?: unknown;
  toolOutput?: string;
  durationSeconds?: number;
  model?: string;
  cwd?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    cacheReadTokens: number;
    totalTokens: number;
  };
  error?: string;
  timestamp: string;
}

export interface ActiveRun {
  runId: string;
  conversationId: string;
  prompt: string;
  model: string;
  effort: string;
  mode: string;
  workspacePath: string;
  startedAt: string;
  status: 'running' | 'done' | 'error' | 'aborted';
  events: RunEvent[];
  child?: ChildProcess;
}

const EFFORT_META: Record<string, { order: number; label: string }> = {
  low: { order: 1, label: '低' },
  medium: { order: 2, label: '中' },
  high: { order: 3, label: '高' },
  xhigh: { order: 4, label: '极高' },
  max: { order: 5, label: '极限' },
};

const FAMILY_PRIORITY: Record<string, number> = {
  'Gemini 4 Neon': 1,
  'Gemini 4 Carbon': 2,
  'Gemini 4 Hydrogen': 3,
  'Claude Opus 5.5': 4,
  'Claude Sonnet 5.5': 5,
  'Orchestrator (Neon)': 10,
  'Orchestrator (Carbon)': 11,
  'Orchestrator (Argon)': 12,
};

export class AgyEngine extends EventEmitter {
  private readonly config: AppConfig;
  private proxyUrl: string;
  private modelsCache: { fetchedAt: number; families: ModelFamily[] } = { fetchedAt: 0, families: [] };
  private usageCache: { fetchedAt: number; snapshot: UsageSnapshot } | null = null;
  private readonly runs = new Map<string, ActiveRun>();
  private globalSeq = 0;

  constructor(config: AppConfig, detectedProxy: string) {
    super();
    this.config = config;
    this.proxyUrl = config.agyProxy || detectedProxy;
  }

  public setProxyUrl(proxy: string): void {
    this.proxyUrl = proxy;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (this.proxyUrl) {
      env.HTTP_PROXY = this.proxyUrl;
      env.HTTPS_PROXY = this.proxyUrl;
    }
    return env;
  }

  public getRunningConversationIds(): Set<string> {
    const set = new Set<string>();
    for (const run of this.runs.values()) {
      if (run.status === 'running' && run.conversationId) {
        set.add(run.conversationId);
      }
    }
    return set;
  }

  public getActiveRunStats(): { running: number; max: number; activeRuns: Array<{ runId: string; conversationId: string; model: string; startedAt: string }> } {
    const active: Array<{ runId: string; conversationId: string; model: string; startedAt: string }> = [];
    for (const run of this.runs.values()) {
      if (run.status === 'running') {
        active.push({
          runId: run.runId,
          conversationId: run.conversationId,
          model: run.model,
          startedAt: run.startedAt,
        });
      }
    }
    return {
      running: active.length,
      max: this.config.maxConcurrentRuns,
      activeRuns: active,
    };
  }

  public getRun(runId: string): ActiveRun | undefined {
    return this.runs.get(runId);
  }

  public getRunEventsSince(runId: string, afterSeq: number): RunEvent[] {
    const run = this.runs.get(runId);
    if (!run) return [];
    return run.events.filter((e) => e.seq > afterSeq);
  }

  public async listModels(forceRefresh = false): Promise<ModelFamily[]> {
    if (!forceRefresh && Date.now() - this.modelsCache.fetchedAt < 10 * 60_000 && this.modelsCache.families.length > 0) {
      return this.modelsCache.families;
    }

    try {
      const { stdout } = await execFileAsync(this.config.agyBin, ['models'], {
        env: this.buildEnv(),
        timeout: 20_000,
      });
      const families = this.parseModelsOutput(stdout);
      if (families.length > 0) {
        this.modelsCache = { fetchedAt: Date.now(), families };
        return families;
      }
    } catch {
      // Fall back to cached or default catalog
    }

    if (this.modelsCache.families.length > 0) return this.modelsCache.families;

    return [
      {
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        provider: 'gemini',
        efforts: [
          { key: 'low', label: '低', slug: 'gemini-4-neon-low' },
          { key: 'medium', label: '中', slug: 'gemini-4-neon-medium' },
          { key: 'high', label: '高', slug: 'gemini-4-neon-high' },
          { key: 'xhigh', label: '极高', slug: 'gemini-4-neon-xhigh' },
        ],
        defaultSlug: 'gemini-4-neon-high',
        defaultEffort: 'high',
      },
      {
        id: 'gemini-4-carbon',
        name: 'Gemini 4 Carbon',
        provider: 'gemini',
        efforts: [
          { key: 'low', label: '低', slug: 'gemini-4-carbon-low' },
          { key: 'medium', label: '中', slug: 'gemini-4-carbon-medium' },
          { key: 'high', label: '高', slug: 'gemini-4-carbon-high' },
        ],
        defaultSlug: 'gemini-4-carbon-high',
        defaultEffort: 'high',
      },
      {
        id: 'gemini-4-hydrogen',
        name: 'Gemini 4 Hydrogen',
        provider: 'gemini',
        efforts: [
          { key: 'low', label: '低', slug: 'gemini-4-hydrogen-low' },
          { key: 'medium', label: '中', slug: 'gemini-4-hydrogen-medium' },
          { key: 'high', label: '高', slug: 'gemini-4-hydrogen-high' },
          { key: 'xhigh', label: '极高', slug: 'gemini-4-hydrogen-xhigh' },
        ],
        defaultSlug: 'gemini-4-hydrogen-high',
        defaultEffort: 'high',
      },
      {
        id: 'claude-opus-5-5',
        name: 'Claude Opus 5.5',
        provider: 'claude',
        efforts: [
          { key: 'low', label: '低', slug: 'claude-opus-5-5-low' },
          { key: 'medium', label: '中', slug: 'claude-opus-5-5-medium' },
          { key: 'high', label: '高', slug: 'claude-opus-5-5-high' },
        ],
        defaultSlug: 'claude-opus-5-5-high',
        defaultEffort: 'high',
      },
      {
        id: 'claude-sonnet-5-5',
        name: 'Claude Sonnet 5.5',
        provider: 'claude',
        efforts: [
          { key: 'low', label: '低', slug: 'claude-sonnet-5-5-low' },
          { key: 'medium', label: '中', slug: 'claude-sonnet-5-5-medium' },
          { key: 'high', label: '高', slug: 'claude-sonnet-5-5-high' },
        ],
        defaultSlug: 'claude-sonnet-5-5-high',
        defaultEffort: 'high',
      },
    ];
  }

  private parseModelsOutput(stdout: string): ModelFamily[] {
    const groupMap = new Map<string, ModelFamily>();
    const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    for (const line of lines) {
      const parts = line.split(/\t+/);
      if (parts.length < 2) continue;
      const slug = parts[0].trim();
      const label = parts[1].trim();
      if (!slug || slug.startsWith('Fetching')) continue;

      const effortMatch = slug.match(/-(low|medium|high|xhigh|max)$/i);
      const effortKey = effortMatch ? (effortMatch[1].toLowerCase() as EffortOption['key']) : null;
      const baseName = label.replace(/\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i, '').trim();
      const baseId = effortMatch ? slug.slice(0, -effortMatch[0].length) : slug;
      const provider: ModelFamily['provider'] = slug.includes('claude')
        ? 'claude'
        : slug.includes('orchestrator')
          ? 'orchestrator'
          : 'gemini';

      let fam = groupMap.get(baseName);
      if (!fam) {
        fam = {
          id: baseId,
          name: baseName,
          provider,
          efforts: [],
          defaultSlug: slug,
          defaultEffort: effortKey || 'high',
        };
        groupMap.set(baseName, fam);
      }

      if (effortKey && EFFORT_META[effortKey]) {
        if (!fam.efforts.some((e) => e.key === effortKey)) {
          fam.efforts.push({
            key: effortKey,
            label: EFFORT_META[effortKey].label,
            slug,
          });
        }
      } else if (fam.efforts.length === 0) {
        fam.efforts.push({ key: 'high', label: '标准', slug });
      }
    }

    const families = Array.from(groupMap.values());
    for (const fam of families) {
      fam.efforts.sort((a, b) => (EFFORT_META[a.key]?.order || 9) - (EFFORT_META[b.key]?.order || 9));
      const highOpt = fam.efforts.find((e) => e.key === 'high') || fam.efforts[fam.efforts.length - 1];
      if (highOpt) {
        fam.defaultSlug = highOpt.slug;
        fam.defaultEffort = highOpt.key;
      }
    }

    families.sort((a, b) => (FAMILY_PRIORITY[a.name] ?? 99) - (FAMILY_PRIORITY[b.name] ?? 99));
    return families;
  }

  public async getUsage(forceRefresh = false): Promise<UsageSnapshot> {
    if (!forceRefresh && this.usageCache && Date.now() - this.usageCache.fetchedAt < 60_000) {
      return this.usageCache.snapshot;
    }

    const snapshot: UsageSnapshot = {
      gemini: { fiveHourRemaining: null, fiveHourResetAt: null, weeklyRemaining: null, weeklyResetAt: null },
      claude: { fiveHourRemaining: null, fiveHourResetAt: null, weeklyRemaining: null, weeklyResetAt: null },
      fetchedAt: new Date().toISOString(),
    };

    try {
      const { stdout } = await execFileAsync(this.config.agyBin, ['usage'], {
        env: this.buildEnv(),
        timeout: 20_000,
      });
      snapshot.raw = stdout;
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        const parts = line.split(/\t+/);
        if (parts.length < 3) continue;
        const group = parts[0].toLowerCase();
        const metric = parts[1].toLowerCase();
        const pctMatch = parts[2].match(/(\d+(?:\.\d+)?)\s*%/);
        const pct = pctMatch ? Math.round(Number(pctMatch[1])) : null;
        const resetAt = parts[3] && !parts[3].startsWith('1970-') ? parts[3].trim() : null;

        const target = group.includes('claude') ? snapshot.claude : snapshot.gemini;
        if (metric.includes('five hour') || metric.includes('5 hour')) {
          target.fiveHourRemaining = pct;
          target.fiveHourResetAt = resetAt;
        } else if (metric.includes('weekly')) {
          target.weeklyRemaining = pct;
          target.weeklyResetAt = resetAt;
        }
      }
      this.usageCache = { fetchedAt: Date.now(), snapshot };
    } catch {
      if (this.usageCache) return this.usageCache.snapshot;
    }
    return snapshot;
  }

  public startRun(params: {
    prompt: string;
    conversationId?: string;
    canResumeCli?: boolean;
    model?: string;
    effort?: string;
    mode?: 'auto' | 'accept-edits' | 'plan';
    workspacePath?: string;
  }): ActiveRun {
    const activeCount = this.getActiveRunStats().running;
    if (activeCount >= this.config.maxConcurrentRuns) {
      throw new Error(`当前已有 ${activeCount} 个并发任务正在运行，请等待完成或先中止旧任务`);
    }

    const runId = crypto.randomUUID();
    const model = (params.model || 'gemini-4-neon-high').trim();
    const effort = (params.effort || '').trim();
    const mode = params.mode || 'auto';
    let cwd = (params.workspacePath || this.config.defaultWorkspace || process.cwd()).trim();
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      cwd = this.config.defaultWorkspace && fs.existsSync(this.config.defaultWorkspace)
        ? this.config.defaultWorkspace
        : process.cwd();
    }

    const args: string[] = ['-p', params.prompt, '--output-format', 'stream-json', '--model', model];
    if (effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      args.push('--effort', effort);
    }
    if (mode === 'plan') {
      args.push('--mode', 'plan');
    } else if (mode === 'accept-edits') {
      args.push('--mode', 'accept-edits');
    } else {
      args.push('--mode', 'auto', '--dangerously-skip-permissions');
    }

    if (params.conversationId && params.canResumeCli) {
      args.push('--conversation', params.conversationId);
    }

    const run: ActiveRun = {
      runId,
      conversationId: params.conversationId || `pending-${runId.slice(0, 8)}`,
      prompt: params.prompt,
      model,
      effort,
      mode,
      workspacePath: cwd,
      startedAt: new Date().toISOString(),
      status: 'running',
      events: [],
    };

    const pushEvent = (evt: Omit<RunEvent, 'seq' | 'runId' | 'conversationId' | 'timestamp'>) => {
      const full: RunEvent = {
        ...evt,
        seq: ++this.globalSeq,
        runId: run.runId,
        conversationId: run.conversationId,
        timestamp: new Date().toISOString(),
      };
      run.events.push(full);
      if (run.events.length > 1200) {
        run.events.splice(0, run.events.length - 1000);
      }
      this.emit('run_event', full);
    };

    const child = spawn(this.config.agyBin, args, {
      cwd,
      env: this.buildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    run.child = child;
    this.runs.set(runId, run);

    let stdoutBuffer = '';
    let stderrText = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf-8');
      let nlIdx = stdoutBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = stdoutBuffer.slice(0, nlIdx).trim();
        stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
        nlIdx = stdoutBuffer.indexOf('\n');
        if (!line || line[0] !== '{') continue;

        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          this.handleStreamJson(run, msg, pushEvent);
        } catch {
          // Ignore malformed non-JSON progress lines
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString('utf-8');
      if (stderrText.length > 4000) stderrText = stderrText.slice(-4000);
    });

    child.on('error', (err) => {
      run.status = 'error';
      pushEvent({ type: 'error', error: `无法启动 agy CLI: ${err.message}` });
      this.emit('run_finished', run);
    });

    child.on('close', (code) => {
      run.child = undefined;
      if (run.status === 'aborted') {
        this.emit('run_finished', run);
        return;
      }
      if (run.status === 'running') {
        if (code === 0) {
          run.status = 'done';
          pushEvent({ type: 'done' });
        } else {
          run.status = 'error';
          pushEvent({
            type: 'error',
            error: stderrText.trim() || `agy 进程异常退出 (exit code ${code})`,
          });
        }
      }
      this.emit('run_finished', run);
      // Cleanup old finished runs after 30 minutes
      setTimeout(() => {
        if (this.runs.get(runId)?.status !== 'running') {
          this.runs.delete(runId);
        }
      }, 30 * 60_000).unref();
    });

    return run;
  }

  private handleStreamJson(
    run: ActiveRun,
    msg: Record<string, unknown>,
    pushEvent: (evt: Omit<RunEvent, 'seq' | 'runId' | 'conversationId' | 'timestamp'>) => void,
  ): void {
    const evtType = String(msg.event || '');
    if (evtType === 'init') {
      const cid = typeof msg.conversation_id === 'string' ? msg.conversation_id : '';
      if (cid) run.conversationId = cid;
      const initObj = (msg.init || {}) as Record<string, unknown>;
      pushEvent({
        type: 'init',
        model: String(initObj.model || run.model),
        cwd: String(initObj.cwd || run.workspacePath),
      });
      return;
    }

    if (evtType === 'step_update') {
      const su = (msg.step_update || {}) as Record<string, unknown>;
      if (typeof su.conversation_id === 'string' && su.conversation_id) {
        run.conversationId = su.conversation_id;
      }
      const stepIndex = typeof su.step_index === 'number' ? su.step_index : undefined;
      const stepType = String(su.step_type || '');
      const state = String(su.state || '');

      if (typeof su.thinking_delta === 'string' && su.thinking_delta) {
        pushEvent({ type: 'thinking_delta', stepIndex, text: su.thinking_delta });
      }
      if (typeof su.text_delta === 'string' && su.text_delta) {
        pushEvent({ type: 'text_delta', stepIndex, text: su.text_delta });
      }

      if (stepType === 'tool') {
        const toolInfo = (su.tool_info || {}) as Record<string, unknown>;
        const toolName = String(su.tool_name || toolInfo.name || 'tool');
        if (state === 'ACTIVE') {
          pushEvent({
            type: 'tool_start',
            stepIndex,
            toolName,
            toolParams: toolInfo.parameters,
          });
        } else if (state === 'DONE') {
          pushEvent({
            type: 'tool_done',
            stepIndex,
            toolName,
            toolParams: toolInfo.parameters,
            toolOutput: typeof toolInfo.output === 'string' ? toolInfo.output.slice(0, 4000) : undefined,
            durationSeconds: typeof su.duration_seconds === 'number' ? su.duration_seconds : undefined,
          });
        }
      }

      if (su.usage && typeof su.usage === 'object') {
        const u = su.usage as Record<string, number>;
        pushEvent({
          type: 'usage',
          stepIndex,
          usage: {
            inputTokens: u.input_tokens || 0,
            outputTokens: u.output_tokens || 0,
            thinkingTokens: u.thinking_tokens || 0,
            cacheReadTokens: u.cache_read_tokens || 0,
            totalTokens: u.total_tokens || 0,
          },
        });
      }
      return;
    }

    if (evtType === 'result') {
      const res = (msg.result || {}) as Record<string, unknown>;
      if (typeof res.conversation_id === 'string' && res.conversation_id) {
        run.conversationId = res.conversation_id;
      }
      const u = (res.usage || {}) as Record<string, number>;
      const status = String(res.status || 'SUCCESS').toUpperCase();
      if (status === 'SUCCESS') {
        run.status = 'done';
        pushEvent({
          type: 'done',
          text: typeof res.response === 'string' ? res.response : undefined,
          durationSeconds: typeof res.duration_seconds === 'number' ? res.duration_seconds : undefined,
          usage: {
            inputTokens: u.input_tokens || 0,
            outputTokens: u.output_tokens || 0,
            thinkingTokens: u.thinking_tokens || 0,
            cacheReadTokens: u.cache_read_tokens || 0,
            totalTokens: u.total_tokens || 0,
          },
        });
      } else {
        run.status = 'error';
        pushEvent({
          type: 'error',
          error: String(res.error || res.message || `任务结束状态: ${status}`),
        });
      }
    }
  }

  public abortRun(runId: string): boolean {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return false;
    run.status = 'aborted';
    if (run.child) {
      try {
        run.child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    const evt: RunEvent = {
      seq: ++this.globalSeq,
      runId: run.runId,
      conversationId: run.conversationId,
      type: 'error',
      error: '已由移动端手动中止任务',
      timestamp: new Date().toISOString(),
    };
    run.events.push(evt);
    this.emit('run_event', evt);
    return true;
  }
}
