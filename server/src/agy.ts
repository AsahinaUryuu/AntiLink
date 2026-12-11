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
  aborted?: boolean;
  timestamp: string;
}

export interface ActiveRun {
  runId: string;
  conversationId: string;
  appDataDir?: 'antigravity' | 'antigravity-cli';
  acpSessionId?: string;
  autoTitle?: string;
  prompt: string;
  model: string;
  effort: string;
  mode: string;
  workspacePath: string;
  startedAt: string;
  status: 'running' | 'done' | 'error' | 'aborted';
  nextSeq: number;
  lastTextPreview: string;
  lastError: string;
  events: RunEvent[];
  child?: ChildProcess;
  closePromise?: Promise<void>;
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

  public getActiveRunForConversations(conversationIds: string[]): ActiveRun | undefined {
    const idSet = new Set(conversationIds.filter(Boolean));
    if (idSet.size === 0) return undefined;
    for (const run of this.runs.values()) {
      if (run.status === 'running' && idSet.has(run.conversationId)) {
        return run;
      }
    }
    return undefined;
  }

  public getRunEventsSince(runId: string, afterSeq: number): RunEvent[] {
    const run = this.runs.get(runId);
    if (!run) return [];
    return run.events.filter((e) => e.seq > afterSeq);
  }

  public async waitForConversationIdle(conversationIds: string[], timeoutMs = 4500): Promise<void> {
    const idSet = new Set(conversationIds.filter(Boolean));
    if (idSet.size === 0) return;

    const pending: Promise<void>[] = [];
    for (const run of this.runs.values()) {
      if (idSet.has(run.conversationId) && run.child && run.closePromise) {
        pending.push(run.closePromise);
      }
    }
    if (pending.length === 0) return;

    await Promise.race([
      Promise.all(pending),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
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
    appDataDir?: 'antigravity' | 'antigravity-cli';
    useAcp?: boolean;
    inlineImages?: Array<{ mimeType: string; dataBase64: string }>;
    model?: string;
    effort?: string;
    mode?: 'auto' | 'accept-edits' | 'plan';
    workspacePath?: string;
  }): ActiveRun {
    const activeCount = this.getActiveRunStats().running;
    if (activeCount >= this.config.maxConcurrentRuns) {
      throw new Error(`当前已有 ${activeCount} 个并发任务正在运行，请等待完成或先中止旧任务`);
    }
    if (params.conversationId && !params.conversationId.startsWith('pending-')) {
      const existingSame = this.getActiveRunForConversations([params.conversationId]);
      if (existingSame) {
        throw new Error('该对话已有任务正在执行，请等待完成或先中止后再发新指令');
      }
    }

    const runId = crypto.randomUUID();
    const model = (params.model || 'gemini-4-neon-high').trim();
    const effort = (params.effort || '').trim();
    const mode = params.mode || 'auto';
    const appDataDir: 'antigravity' | 'antigravity-cli' = params.appDataDir || 'antigravity';
    const useAcp = params.useAcp !== false && appDataDir === 'antigravity';

    let cwd = (params.workspacePath || this.config.defaultWorkspace || process.cwd()).trim();
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      cwd = this.config.defaultWorkspace && fs.existsSync(this.config.defaultWorkspace)
        ? this.config.defaultWorkspace
        : process.cwd();
    }

    const run: ActiveRun = {
      runId,
      conversationId: params.conversationId || `pending-${runId.slice(0, 8)}`,
      appDataDir,
      prompt: params.prompt,
      model,
      effort,
      mode,
      workspacePath: cwd,
      startedAt: new Date().toISOString(),
      status: 'running',
      nextSeq: 0,
      lastTextPreview: '',
      lastError: '',
      events: [],
    };

    const pushEvent = (evt: Omit<RunEvent, 'seq' | 'runId' | 'conversationId' | 'timestamp'>) => {
      const full: RunEvent = {
        ...evt,
        seq: ++run.nextSeq,
        runId: run.runId,
        conversationId: run.conversationId,
        timestamp: new Date().toISOString(),
      };
      run.events.push(full);
      if (run.events.length > 1500) {
        run.events.splice(0, run.events.length - 1200);
      }
      this.emit('run_event', full);
    };

    const scheduleCleanup = () => {
      setTimeout(() => {
        if (this.runs.get(runId)?.status !== 'running') {
          this.runs.delete(runId);
        }
      }, 30 * 60_000).unref();
    };

    if (useAcp) {
      this.launchAcpRun(run, params, cwd, pushEvent, scheduleCleanup);
      return run;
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

    const child = spawn(this.config.agyBin, args, {
      cwd,
      env: this.buildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    run.child = child;
    let resolveClose!: () => void;
    run.closePromise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    this.runs.set(runId, run);

    let stdoutBuffer = '';
    let stderrText = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      if (run.status !== 'running') return;
      stdoutBuffer += chunk.toString('utf-8');
      let nlIdx = stdoutBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = stdoutBuffer.slice(0, nlIdx).trim();
        stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
        nlIdx = stdoutBuffer.indexOf('\n');
        if (!line || line[0] !== '{') continue;

        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (run.status !== 'running') return;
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
      run.child = undefined;
      resolveClose();
      if (run.status !== 'running') return;
      run.status = 'error';
      run.lastError = `无法启动 agy CLI: ${err.message}`;
      pushEvent({ type: 'error', error: run.lastError });
      this.emit('run_finished', run);
      scheduleCleanup();
    });

    child.on('close', (code) => {
      run.child = undefined;
      resolveClose();
      if (run.status === 'aborted') {
        this.emit('run_finished', run);
        scheduleCleanup();
        return;
      }
      if (run.status === 'running') {
        if (code === 0) {
          run.status = 'done';
          pushEvent({ type: 'done' });
        } else {
          run.status = 'error';
          run.lastError = stderrText.trim() || `agy 进程异常退出 (exit code ${code})`;
          pushEvent({
            type: 'error',
            error: run.lastError,
          });
        }
      }
      this.emit('run_finished', run);
      scheduleCleanup();
    });

    return run;
  }

  /**
   * Run a turn via official `agy acp --stdio --app-data-dir antigravity`,
   * sharing the exact conversation database with the PC Antigravity Desktop App!
   */
  private launchAcpRun(
    run: ActiveRun,
    params: {
      prompt: string;
      conversationId?: string;
      canResumeCli?: boolean;
      inlineImages?: Array<{ mimeType: string; dataBase64: string }>;
      model?: string;
      effort?: string;
      mode?: 'auto' | 'accept-edits' | 'plan';
    },
    cwd: string,
    pushEvent: (evt: Omit<RunEvent, 'seq' | 'runId' | 'conversationId' | 'timestamp'>) => void,
    scheduleCleanup: () => void,
  ): void {
    const args: string[] = ['acp', '--stdio', '--app-data-dir', run.appDataDir || 'antigravity'];
    if (run.mode !== 'plan') {
      args.push('--dangerously-skip-permissions');
    }

    const child = spawn(this.config.agyBin, args, {
      cwd,
      env: this.buildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    run.child = child;
    let resolveClose!: () => void;
    run.closePromise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    this.runs.set(run.runId, run);

    let nextRpcId = 1;
    const pendingRpc = new Map<
      number,
      { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();
    const toolMetaMap = new Map<string, { stepIndex: number; startedAt: number; name: string; params: unknown }>();
    let syntheticStepCounter = 1000;
    let stdoutBuffer = '';
    let stderrText = '';
    let finishedEmitted = false;

    const emitFinishedOnce = () => {
      if (finishedEmitted) return;
      finishedEmitted = true;
      this.emit('run_finished', run);
      scheduleCleanup();
    };

    const writeRpc = (obj: Record<string, unknown>) => {
      if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) return;
      try {
        child.stdin.write(`${JSON.stringify(obj)}\n`);
      } catch {
        // ignore broken pipe on abort
      }
    };

    const sendRpc = (method: string, rpcParams: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = nextRpcId++;
      return new Promise((resolve, reject) => {
        pendingRpc.set(id, { resolve, reject });
        writeRpc({ jsonrpc: '2.0', id, method, params: rpcParams });
      });
    };

    const parseStepIndex = (messageId: unknown): number => {
      if (typeof messageId === 'string') {
        const m = messageId.match(/(\d+)/);
        if (m) return Number(m[1]);
      }
      return 0;
    };

    const extractToolOutput = (update: Record<string, unknown>): string | undefined => {
      if (typeof update.rawOutput === 'string' && update.rawOutput) {
        return update.rawOutput.slice(0, 4000);
      }
      if (update.rawOutput && typeof update.rawOutput === 'object') {
        try {
          return JSON.stringify(update.rawOutput, null, 2).slice(0, 4000);
        } catch {
          // ignore
        }
      }
      if (Array.isArray(update.content)) {
        const parts: string[] = [];
        for (const item of update.content) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          if (typeof obj.text === 'string') parts.push(obj.text);
          else if (obj.content && typeof obj.content === 'object') {
            const inner = obj.content as Record<string, unknown>;
            if (typeof inner.text === 'string') parts.push(inner.text);
          }
        }
        if (parts.length > 0) return parts.join('\n').slice(0, 4000);
      }
      return undefined;
    };

    const handleAcpUpdate = (update: Record<string, unknown>) => {
      if (run.status !== 'running') return;
      const kind = String(update.sessionUpdate || '');

      if (kind === 'session_info_update' && typeof update.title === 'string' && update.title.trim()) {
        run.autoTitle = update.title.trim();
        this.emit('session_title', { conversationId: run.conversationId, title: run.autoTitle });
        return;
      }

      if (kind === 'agent_thought_chunk') {
        const content = (update.content || {}) as Record<string, unknown>;
        const text = typeof content.text === 'string' ? content.text : '';
        if (text) {
          pushEvent({
            type: 'thinking_delta',
            stepIndex: parseStepIndex(update.messageId),
            text,
          });
        }
        return;
      }

      if (kind === 'agent_message_chunk') {
        const content = (update.content || {}) as Record<string, unknown>;
        const text = typeof content.text === 'string' ? content.text : '';
        if (text) {
          run.lastTextPreview = (run.lastTextPreview + text).slice(-400);
          pushEvent({
            type: 'text_delta',
            stepIndex: parseStepIndex(update.messageId),
            text,
          });
        }
        return;
      }

      if (kind === 'tool_call') {
        const callId = String(update.toolCallId || `tc-${syntheticStepCounter}`);
        let meta = toolMetaMap.get(callId);
        if (!meta) {
          meta = {
            stepIndex: syntheticStepCounter++,
            startedAt: Date.now(),
            name: String(update.name || update.title || 'tool'),
            params: update.rawInput ?? update.args,
          };
          toolMetaMap.set(callId, meta);
        }
        pushEvent({
          type: 'tool_start',
          stepIndex: meta.stepIndex,
          toolName: meta.name,
          toolParams: meta.params,
        });
        return;
      }

      if (kind === 'tool_call_update') {
        const callId = String(update.toolCallId || '');
        const status = String(update.status || '').toLowerCase();
        let meta = toolMetaMap.get(callId);
        if (!meta) {
          meta = {
            stepIndex: syntheticStepCounter++,
            startedAt: Date.now(),
            name: String(update.name || update.title || 'tool'),
            params: update.rawInput ?? update.args,
          };
          toolMetaMap.set(callId, meta);
        }
        if (status === 'completed' || status === 'failed' || status === 'error') {
          const durationSeconds = Math.max(0.1, (Date.now() - meta.startedAt) / 1000);
          pushEvent({
            type: 'tool_done',
            stepIndex: meta.stepIndex,
            toolName: String(update.name || meta.name || 'tool'),
            toolParams: update.rawInput ?? update.args ?? meta.params,
            toolOutput: extractToolOutput(update),
            durationSeconds,
          });
        }
      }
    };

    const handleServerRequest = (msg: Record<string, unknown>) => {
      const id = msg.id;
      const method = String(msg.method || '');
      if (method === 'session/request_permission') {
        const p = (msg.params || {}) as Record<string, unknown>;
        const options = Array.isArray(p.options) ? (p.options as Array<Record<string, unknown>>) : [];
        const preferAllow = run.mode !== 'plan';
        const chosen =
          options.find((o) =>
            preferAllow
              ? String(o.kind || '').includes('allow') || String(o.optionId || '').includes('allow')
              : String(o.kind || '').includes('reject') || String(o.optionId || '').includes('reject'),
          ) || options[0];
        writeRpc({
          jsonrpc: '2.0',
          id,
          result: chosen
            ? { outcome: { outcome: 'selected', optionId: String(chosen.optionId || 'allow_once') } }
            : { outcome: { outcome: 'cancelled' } },
        });
        return;
      }
      writeRpc({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported client method: ${method}` } });
    };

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
          if (typeof msg.id === 'number' && !msg.method) {
            const waiter = pendingRpc.get(msg.id);
            if (waiter) {
              pendingRpc.delete(msg.id);
              if (msg.error) {
                const errObj = msg.error as Record<string, unknown>;
                waiter.reject(new Error(String(errObj.message || 'ACP RPC error')));
              } else {
                waiter.resolve((msg.result || {}) as Record<string, unknown>);
              }
            }
          } else if (msg.id !== undefined && typeof msg.method === 'string') {
            handleServerRequest(msg);
          } else if (msg.method === 'session/update') {
            const p = (msg.params || {}) as Record<string, unknown>;
            const update = (p.update || {}) as Record<string, unknown>;
            handleAcpUpdate(update);
          }
        } catch {
          // ignore malformed non-JSON lines
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString('utf-8');
      if (stderrText.length > 4000) stderrText = stderrText.slice(-4000);
    });

    const rejectAllPending = (reason: string) => {
      for (const [, w] of pendingRpc.entries()) {
        w.reject(new Error(reason));
      }
      pendingRpc.clear();
    };

    let shuttingDownCleanly = false;

    const waitForChildClose = async (timeoutMs: number): Promise<void> => {
      if (!run.closePromise) return;
      await Promise.race([
        run.closePromise,
        new Promise<void>((resolve) => {
          setTimeout(resolve, timeoutMs).unref();
        }),
      ]);
    };

    const gracefulShutdownChild = (forceAfterMs = 8000) => {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (run.child === child) {
          const pid = child.pid;
          if (process.platform === 'win32' && pid) {
            try {
              const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
                stdio: 'ignore',
                windowsHide: true,
              });
              killer.on('error', () => {});
            } catch {
              // ignore
            }
          }
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      }, forceAfterMs).unref();
    };

    child.on('error', (err) => {
      run.child = undefined;
      rejectAllPending(err.message);
      resolveClose();
      if (!shuttingDownCleanly && run.status === 'running') {
        run.status = 'error';
        run.lastError = `无法启动 agy ACP 服务: ${err.message}`;
        pushEvent({ type: 'error', error: run.lastError });
        emitFinishedOnce();
      } else if (run.status === 'aborted') {
        emitFinishedOnce();
      }
    });

    child.on('close', (code) => {
      run.child = undefined;
      rejectAllPending(`agy ACP 进程已退出 (code ${code})`);
      resolveClose();
      if (!shuttingDownCleanly && run.status === 'running') {
        run.status = 'error';
        run.lastError = stderrText.trim() || `agy ACP 进程异常退出 (exit code ${code})`;
        pushEvent({ type: 'error', error: run.lastError });
        emitFinishedOnce();
      } else if (run.status === 'aborted') {
        emitFinishedOnce();
      }
    });

    // Execute ACP session handshake + prompt asynchronously
    void (async () => {
      try {
        await sendRpc('initialize', {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'antilink-host', version: '1.4.0' },
        });
        if (run.status !== 'running') {
          gracefulShutdownChild();
          return;
        }

        let sessionId = '';
        if (params.conversationId && params.canResumeCli) {
          try {
            const resumed = await sendRpc('session/resume', {
              sessionId: params.conversationId,
              cwd,
              mcpServers: [],
            });
            sessionId = String(resumed.sessionId || params.conversationId);
          } catch {
            // Fall back cleanly to creating a new session if resume is rejected
            const created = await sendRpc('session/new', { cwd, mcpServers: [] });
            sessionId = String(created.sessionId || '');
          }
        } else {
          const created = await sendRpc('session/new', { cwd, mcpServers: [] });
          sessionId = String(created.sessionId || '');
        }

        if (!sessionId) {
          throw new Error('ACP 未返回有效的会话 ID');
        }
        run.acpSessionId = sessionId;
        run.conversationId = sessionId;
        pushEvent({
          type: 'init',
          model: run.model,
          cwd,
        });

        if (run.status !== 'running') {
          gracefulShutdownChild();
          return;
        }

        await sendRpc('session/set_mode', { sessionId, modeId: run.mode }).catch(() => {});
        if (run.model) {
          await sendRpc('session/set_model', { sessionId, modelId: run.model }).catch(() => {});
        }
        if (run.status !== 'running') {
          gracefulShutdownChild();
          return;
        }

        const promptBlocks: Array<Record<string, unknown>> = [{ type: 'text', text: params.prompt }];
        if (params.inlineImages && params.inlineImages.length > 0) {
          for (const img of params.inlineImages.slice(0, 4)) {
            promptBlocks.push({
              type: 'image',
              mimeType: img.mimeType,
              data: img.dataBase64,
            });
          }
        }

        const promptRes = await sendRpc('session/prompt', {
          sessionId,
          prompt: promptBlocks,
        });

        if (run.status !== 'running') {
          shuttingDownCleanly = true;
          gracefulShutdownChild(2000);
          return;
        }

        const stopReason = String(promptRes.stopReason || 'end_turn');
        if (stopReason === 'cancelled') {
          shuttingDownCleanly = true;
          gracefulShutdownChild(3000);
          await waitForChildClose(3500);
          if (run.status === 'running') {
            run.status = 'aborted';
            pushEvent({ type: 'error', aborted: true, error: '已由移动端手动中止任务' });
          }
          emitFinishedOnce();
          return;
        }

        // Let agy acp cleanly flush transcript.jsonl and checkpoint SQLite DB on EOF before marking done
        const u = (promptRes.usage || {}) as Record<string, number>;
        shuttingDownCleanly = true;
        gracefulShutdownChild(8000);
        await waitForChildClose(8500);
        if (run.status !== 'running') {
          emitFinishedOnce();
          return;
        }

        run.status = 'done';
        pushEvent({
          type: 'done',
          text: run.lastTextPreview || undefined,
          usage:
            (u.inputTokens || 0) + (u.outputTokens || 0) + (u.cachedReadTokens || 0) > 0
              ? {
                  inputTokens: u.inputTokens || 0,
                  outputTokens: u.outputTokens || 0,
                  thinkingTokens: u.thoughtTokens || 0,
                  cacheReadTokens: u.cachedReadTokens || 0,
                  totalTokens: u.totalTokens || 0,
                }
              : undefined,
        });
        emitFinishedOnce();
      } catch (err) {
        shuttingDownCleanly = true;
        gracefulShutdownChild(3000);
        await waitForChildClose(3500);
        if (run.status === 'running') {
          run.status = 'error';
          run.lastError = (err as Error).message || stderrText.trim() || 'ACP 执行失败';
          pushEvent({ type: 'error', error: run.lastError });
        }
        emitFinishedOnce();
      }
    })();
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
        if (run.lastTextPreview.length < 400) {
          run.lastTextPreview = (run.lastTextPreview + su.text_delta).slice(-400);
        } else {
          run.lastTextPreview = (run.lastTextPreview + su.text_delta).slice(-400);
        }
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
        if (typeof res.response === 'string' && res.response.trim()) {
          run.lastTextPreview = res.response.trim().slice(0, 240);
        }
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
        run.lastError = String(res.error || res.message || `任务结束状态: ${status}`);
        pushEvent({
          type: 'error',
          error: run.lastError,
        });
      }
    }
  }

  public abortRun(runId: string): boolean {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return false;
    run.status = 'aborted';
    if (run.child) {
      const childRef = run.child;
      const pid = childRef.pid;
      const forceKill = () => {
        if (run.child !== childRef) return;
        if (process.platform === 'win32' && pid) {
          try {
            const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
              stdio: 'ignore',
              windowsHide: true,
            });
            killer.on('error', () => {});
          } catch {
            // ignore
          }
        }
        try {
          childRef.kill('SIGTERM');
        } catch {
          // ignore
        }
      };

      // For ACP sessions, send graceful session/cancel first so SQLite WAL checkpoints cleanly, then force-kill if still alive
      if (run.acpSessionId && childRef.stdin && !childRef.stdin.destroyed && childRef.stdin.writable) {
        try {
          childRef.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: run.acpSessionId } })}\n`,
          );
          setTimeout(() => {
            try {
              childRef.stdin?.end();
            } catch {
              // ignore
            }
          }, 250).unref();
        } catch {
          // ignore
        }
        setTimeout(forceKill, 1600).unref();
      } else {
        forceKill();
      }
    }
    const evt: RunEvent = {
      seq: ++run.nextSeq,
      runId: run.runId,
      conversationId: run.conversationId,
      type: 'error',
      aborted: true,
      error: '已由移动端手动中止任务',
      timestamp: new Date().toISOString(),
    };
    run.events.push(evt);
    this.emit('run_event', evt);
    return true;
  }
}
