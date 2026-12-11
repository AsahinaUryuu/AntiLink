import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface HeatmapCell {
  date: string; // YYYY-MM-DD
  weekday: number; // 0=Mon..6=Sun
  tokens: number;
  turns: number;
  level: 0 | 1 | 2 | 3 | 4 | 5;
}

export interface TelemetryStats {
  todayTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  totalTurns: number;
  heatmap: HeatmapCell[]; // 21 * 7 = 147 cells (column-major or chronological)
  activeDays: number;
  updatedAt: string;
}

export interface ProjectGroupSummary {
  key: string;
  name: string;
  workspacePath: string;
  count: number;
  unreadCount: number;
  runningCount: number;
  lastUpdatedAt: string;
}

export interface ConversationSummaryItem {
  id: string;
  source: 'cli' | 'desktop';
  title: string;
  isProject: boolean;
  projectKey: string;
  projectName: string;
  workspacePath: string;
  preview: string;
  model: string;
  modelFamily: 'gemini' | 'claude' | 'other';
  updatedAt: string;
  createdAt: string;
  turnCount: number;
  totalTokens: number;
  unreadCount: number;
  pinned: boolean;
  archived: boolean;
  isRunning: boolean;
}

export interface ChatAttachmentItem {
  name: string;
  path: string;
  mimeType?: string;
  size?: number;
  isImage?: boolean;
  previewUrl?: string;
  downloadUrl?: string;
}

export interface ParsedChatMessage {
  id: string;
  stepIndex: number;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  attachments?: ChatAttachmentItem[];
  thinking?: string;
  toolName?: string;
  toolParams?: unknown;
  toolOutput?: string;
  durationSeconds?: number;
  model?: string;
  createdAt: string;
  usage?: {
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
  };
}

export interface SessionMetaOverride {
  title?: string;
  titleManual?: boolean;
  workspacePath?: string;
  model?: string;
  effort?: string;
  pinned?: boolean;
  archived?: boolean;
  deleted?: boolean;
  lastReadAt?: string;
  lastKnownReplyAt?: string;
  unreadCount?: number;
  source?: 'cli' | 'desktop';
  linkedCliConversationId?: string;
}

interface CachedTranscriptStats {
  mtimeMs: number;
  size: number;
  conversationId: string;
  source: 'cli' | 'desktop';
  daily: Record<string, { tokens: number; turns: number; input: number; cacheRead: number }>;
  totalInput: number;
  totalCacheRead: number;
  totalOutput: number;
  turns: number;
  firstUserText: string;
  lastPreviewText: string;
  lastModel: string;
  firstAt: string;
  lastAt: string;
}

interface SqliteSummaryRow {
  conversation_id: string;
  title: string;
  preview: string;
  step_count: number;
  last_modified_time: string;
  workspace_uris: string;
  project_id: string;
  project_name: string;
  parent_conversation_id: string;
  app_data_dir: string;
}

function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseWorkspaceUri(rawUris: string): string {
  if (!rawUris) return '';
  try {
    const arr = JSON.parse(rawUris);
    if (Array.isArray(arr) && arr.length > 0 && typeof arr[0] === 'string') {
      return decodeFileUri(arr[0]);
    }
  } catch {
    if (rawUris.startsWith('file://')) return decodeFileUri(rawUris);
  }
  return '';
}

function decodeFileUri(uri: string): string {
  try {
    let p = decodeURIComponent(uri.replace(/^file:\/\/\/?/i, ''));
    if (/^[a-zA-Z]:/.test(p)) {
      p = p[0].toUpperCase() + p.slice(1).replace(/\//g, '\\');
    }
    return p;
  } catch {
    return uri;
  }
}

export function extractAttachmentsFromUserContent(raw: string): ChatAttachmentItem[] {
  if (!raw) return [];
  const blockMatch = raw.match(/<ANTILINK_ATTACHMENTS>([\s\S]*?)<\/ANTILINK_ATTACHMENTS>/i);
  if (!blockMatch) return [];
  const lines = blockMatch[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const items: ChatAttachmentItem[] = [];
  for (const line of lines) {
    const m = line.match(/^\[([^|\]]+)\|([^|\]]*)\|(\d*)\]\s*(.+)$/);
    if (m) {
      const name = m[1].trim();
      const mimeType = m[2].trim() || undefined;
      const size = m[3] ? Number(m[3]) : undefined;
      const filePath = m[4].trim();
      if (filePath) {
        items.push({
          name: name || path.basename(filePath),
          path: filePath,
          mimeType,
          size: Number.isFinite(size) ? size : undefined,
          isImage: Boolean(mimeType?.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(filePath)),
        });
      }
    }
  }
  return items;
}

export function cleanUserContent(raw: string): string {
  if (!raw) return '';
  const match = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const extracted = match
    ? match[1].trim()
    : raw.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '').trim();
  return extracted
    .replace(/<ANTILINK_EDIT_NOTICE>[\s\S]*?<\/ANTILINK_EDIT_NOTICE>\s*/gi, '')
    .replace(/<ANTILINK_ATTACHMENTS>[\s\S]*?<\/ANTILINK_ATTACHMENTS>\s*/gi, '')
    .replace(/^（用户随本条指令上传了以上本地文件\/图片，请先使用 read_file 工具查看对应路径后再回复）\s*/m, '')
    .trim();
}

function detectModelFamily(model: string): 'gemini' | 'claude' | 'other' {
  const m = (model || '').toLowerCase();
  if (m.includes('claude')) return 'claude';
  if (m.includes('gemini') || m.includes('orchestrator')) return 'gemini';
  return 'gemini';
}

function cleanPreviewText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*`>\n\r]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function normalizeWorkspaceKey(workspacePath: string): string {
  if (!workspacePath) return '';
  return workspacePath.trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
}

const GENERIC_PROJECT_NAMES = new Set(['cli project', 'default-cli-project', 'outside-of-project', 'antigravity']);

function isMeaningfulProjectName(name: string): boolean {
  const n = (name || '').trim();
  return Boolean(n) && !GENERIC_PROJECT_NAMES.has(n.toLowerCase());
}

function deriveProjectName(workspacePath: string, ftsProjectName: string): string {
  if (isMeaningfulProjectName(ftsProjectName)) return ftsProjectName.trim();
  if (workspacePath) {
    const base = path.basename(workspacePath.replace(/[\\/]+$/, ''));
    if (base) return base;
  }
  return '';
}

export class TelemetryService {
  private readonly metaPath: string;
  private readonly transcriptCache = new Map<string, CachedTranscriptStats>();
  private metaOverrides: Record<string, SessionMetaOverride> = {};
  private sqliteCache: { fetchedAt: number; map: Map<string, SqliteSummaryRow> } = {
    fetchedAt: 0,
    map: new Map(),
  };

  constructor(dataDir: string) {
    this.metaPath = path.join(dataDir, 'session-meta.json');
    this.loadMeta();
  }

  private loadMeta(): void {
    try {
      if (fs.existsSync(this.metaPath)) {
        this.metaOverrides = JSON.parse(fs.readFileSync(this.metaPath, 'utf-8')) as Record<
          string,
          SessionMetaOverride
        >;
      }
    } catch {
      this.metaOverrides = {};
    }
  }

  private saveMeta(): void {
    fs.mkdirSync(path.dirname(this.metaPath), { recursive: true });
    const tmp = `${this.metaPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.metaOverrides, null, 2));
    fs.renameSync(tmp, this.metaPath);
  }

  public getSessionMeta(id: string): SessionMetaOverride {
    return this.metaOverrides[id] || {};
  }

  public updateSessionMeta(id: string, patch: Partial<SessionMetaOverride>): SessionMetaOverride {
    this.metaOverrides[id] = {
      ...(this.metaOverrides[id] || {}),
      ...patch,
    };
    this.saveMeta();
    return this.metaOverrides[id];
  }

  public markConversationRead(id: string): void {
    this.updateSessionMeta(id, {
      unreadCount: 0,
      lastReadAt: new Date().toISOString(),
    });
  }

  public incrementUnread(id: string): void {
    const prev = this.metaOverrides[id]?.unreadCount || 0;
    this.updateSessionMeta(id, {
      unreadCount: prev + 1,
      lastKnownReplyAt: new Date().toISOString(),
    });
  }

  public getTotalUnread(): number {
    return Object.values(this.metaOverrides).reduce(
      (acc, m) => (m.deleted || m.archived ? acc : acc + (m.unreadCount || 0)),
      0,
    );
  }

  public invalidateConversationCache(conversationId: string): void {
    for (const [filePath, cached] of this.transcriptCache.entries()) {
      if (cached.conversationId === conversationId) {
        this.transcriptCache.delete(filePath);
      }
    }
    this.sqliteCache.fetchedAt = 0;
  }

  public deleteConversation(id: string, purgeLocalCli = false): { purgedCli: boolean } {
    this.updateSessionMeta(id, { deleted: true, archived: false, pinned: false, unreadCount: 0 });
    let purgedCli = false;
    if (purgeLocalCli && /^[a-zA-Z0-9_-]{6,80}$/.test(id)) {
      const cliDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', id);
      try {
        if (fs.existsSync(cliDir)) {
          fs.rmSync(cliDir, { recursive: true, force: true });
          purgedCli = true;
        }
      } catch {
        // ignore disk cleanup failure
      }
    }
    return { purgedCli };
  }

  private getBrainRoots(): Array<{ dir: string; source: 'cli' | 'desktop'; dbPath: string }> {
    const home = os.homedir();
    return [
      {
        dir: path.join(home, '.gemini', 'antigravity-cli', 'brain'),
        source: 'cli',
        dbPath: path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'),
      },
      {
        dir: path.join(home, '.gemini', 'antigravity', 'brain'),
        source: 'desktop',
        dbPath: path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db'),
      },
    ];
  }

  private async fetchSqliteSummaries(): Promise<Map<string, SqliteSummaryRow>> {
    if (Date.now() - this.sqliteCache.fetchedAt < 20_000 && this.sqliteCache.map.size > 0) {
      return this.sqliteCache.map;
    }

    const dbs = this.getBrainRoots()
      .map((r) => r.dbPath)
      .filter((p) => fs.existsSync(p));

    const map = new Map<string, SqliteSummaryRow>();
    if (dbs.length === 0) return map;

    const pyScript = [
      'import sys, json, sqlite3',
      'out = {}',
      'for db in sys.argv[1:]:',
      '  try:',
      '    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2)',
      '    cur = con.cursor()',
      '    proj_map = {}',
      '    try:',
      '      for cid, pname in cur.execute("SELECT conversation_id, MAX(project) FROM conversations_fts WHERE project != \'\' GROUP BY conversation_id").fetchall():',
      '        if pname: proj_map[cid] = pname',
      '    except Exception:',
      '      pass',
      '    rows = cur.execute("SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, project_id, parent_conversation_id, app_data_dir FROM conversation_summaries").fetchall()',
      '    for r in rows:',
      '      cid = r[0]',
      '      prev = out.get(cid)',
      '      pname = proj_map.get(cid, "") or (prev["project_name"] if prev else "")',
      '      if (not prev) or (r[1] and not prev["title"]) or (str(r[4]) > str(prev["last_modified_time"])):',
      '        out[cid] = {"conversation_id": r[0], "title": r[1] or (prev["title"] if prev else ""), "preview": r[2] or "", "step_count": r[3] or 0, "last_modified_time": str(r[4] or ""), "workspace_uris": r[5] or (prev["workspace_uris"] if prev else ""), "project_id": r[6] or (prev["project_id"] if prev else ""), "project_name": pname, "parent_conversation_id": r[7] or "", "app_data_dir": r[8] or ""}',
      '      elif pname and not prev["project_name"]:',
      '        prev["project_name"] = pname',
      '    con.close()',
      '  except Exception:',
      '    pass',
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');

    try {
      const { stdout } = await execFileAsync('python', ['-X', 'utf8', '-c', pyScript, ...dbs], {
        timeout: 6000,
        maxBuffer: 12 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout || '{}') as Record<string, SqliteSummaryRow>;
      for (const [k, v] of Object.entries(parsed)) {
        map.set(k, v);
      }
      this.sqliteCache = { fetchedAt: Date.now(), map };
    } catch {
      // Fall back silently to transcript-only parsing
    }
    return map;
  }

  private parseTranscriptStats(
    filePath: string,
    conversationId: string,
    source: 'cli' | 'desktop',
  ): CachedTranscriptStats | null {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return null;
    }

    const cached = this.transcriptCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached;
    }

    const daily: Record<string, { tokens: number; turns: number; input: number; cacheRead: number }> = {};
    let totalInput = 0;
    let totalCacheRead = 0;
    let totalOutput = 0;
    let turns = 0;
    let firstUserText = '';
    let lastPreviewText = '';
    let lastModel = '';
    let firstAt = '';
    let lastAt = '';

    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const lines = raw.split(/\r?\n/);
      for (const line of lines) {
        if (!line || line[0] !== '{') continue;
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        const createdAt = typeof obj.created_at === 'string' ? obj.created_at : '';
        if (createdAt) {
          if (!firstAt) firstAt = createdAt;
          lastAt = createdAt;
        }

        const type = String(obj.type || '');
        const model = typeof obj.model === 'string' ? obj.model : '';
        if (model) lastModel = model;

        const inTok = typeof obj.input_tokens === 'number' ? obj.input_tokens : 0;
        const cacheTok = typeof obj.cache_read_tokens === 'number' ? obj.cache_read_tokens : 0;
        const outTok = typeof obj.output_tokens === 'number' ? obj.output_tokens : 0;
        const stepTokens = inTok + cacheTok + outTok;

        if (stepTokens > 0) {
          totalInput += inTok;
          totalCacheRead += cacheTok;
          totalOutput += outTok;
        }

        const isTurn = type === 'USER_INPUT' || type === 'PLANNER_RESPONSE';
        if (isTurn) turns += 1;

        if ((stepTokens > 0 || isTurn) && createdAt) {
          const dt = new Date(createdAt);
          if (!Number.isNaN(dt.getTime())) {
            const key = toLocalDateStr(dt);
            const bucket = daily[key] || { tokens: 0, turns: 0, input: 0, cacheRead: 0 };
            bucket.tokens += stepTokens;
            bucket.input += inTok;
            bucket.cacheRead += cacheTok;
            if (isTurn) bucket.turns += 1;
            daily[key] = bucket;
          }
        }

        if (type === 'USER_INPUT' && typeof obj.content === 'string') {
          const cleaned = cleanUserContent(obj.content);
          if (cleaned && !firstUserText) {
            firstUserText = cleanPreviewText(cleaned);
          }
          if (cleaned) {
            lastPreviewText = cleanPreviewText(cleaned);
          }
        } else if (type === 'PLANNER_RESPONSE') {
          const text =
            (typeof obj.content === 'string' && obj.content.trim()) ||
            (typeof obj.response === 'string' && obj.response.trim()) ||
            (typeof obj.thinking === 'string' && obj.thinking.trim()) ||
            '';
          if (text) {
            lastPreviewText = cleanPreviewText(text);
          }
        }
      }
    } catch {
      return null;
    }

    const result: CachedTranscriptStats = {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      conversationId,
      source,
      daily,
      totalInput,
      totalCacheRead,
      totalOutput,
      turns,
      firstUserText,
      lastPreviewText,
      lastModel,
      firstAt: firstAt || new Date(stat.birthtimeMs).toISOString(),
      lastAt: lastAt || new Date(stat.mtimeMs).toISOString(),
    };
    this.transcriptCache.set(filePath, result);
    return result;
  }

  private scanAllTranscripts(): CachedTranscriptStats[] {
    const byId = new Map<string, CachedTranscriptStats>();
    for (const root of this.getBrainRoots()) {
      if (!fs.existsSync(root.dir)) continue;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(root.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const cid = entry.name;
        const tPath = path.join(root.dir, cid, '.system_generated', 'logs', 'transcript.jsonl');
        if (!fs.existsSync(tPath)) continue;
        const parsed = this.parseTranscriptStats(tPath, cid, root.source);
        if (!parsed) continue;
        const existing = byId.get(cid);
        if (!existing || parsed.mtimeMs > existing.mtimeMs) {
          byId.set(cid, parsed);
        }
      }
    }
    return Array.from(byId.values());
  }

  public computeTelemetry(): TelemetryStats {
    const all = this.scanAllTranscripts();
    const dailyTotals = new Map<string, { tokens: number; turns: number }>();

    let totalInput = 0;
    let totalCacheRead = 0;
    let totalOutput = 0;
    let totalTurns = 0;

    for (const item of all) {
      totalInput += item.totalInput;
      totalCacheRead += item.totalCacheRead;
      totalOutput += item.totalOutput;
      totalTurns += item.turns;
      for (const [day, d] of Object.entries(item.daily)) {
        const cur = dailyTotals.get(day) || { tokens: 0, turns: 0 };
        cur.tokens += d.tokens;
        cur.turns += d.turns;
        dailyTotals.set(day, cur);
      }
    }

    const totalTokens = totalInput + totalCacheRead + totalOutput;
    const cacheDenominator = totalInput + totalCacheRead;
    const cacheHitRate =
      cacheDenominator > 0 ? Math.round((totalCacheRead / cacheDenominator) * 1000) / 10 : 0;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = toLocalDateStr(today);
    const todayTokens = dailyTotals.get(todayStr)?.tokens || 0;

    // Build 21 weeks x 7 days = 147 cells ending on the current week's Sunday (or today)
    const totalDays = 21 * 7;
    const startDate = new Date(today);
    startDate.setDate(today.getDate() - (totalDays - 1));

    const rawCells: Array<{ date: string; weekday: number; tokens: number; turns: number }> = [];
    const nonZeroTokens: number[] = [];

    for (let i = 0; i < totalDays; i++) {
      const d = new Date(startDate);
      d.setDate(startDate.getDate() + i);
      const dateStr = toLocalDateStr(d);
      const stats = dailyTotals.get(dateStr) || { tokens: 0, turns: 0 };
      const weekday = (d.getDay() + 6) % 7; // 0=Mon..6=Sun
      rawCells.push({ date: dateStr, weekday, tokens: stats.tokens, turns: stats.turns });
      if (stats.tokens > 0) nonZeroTokens.push(stats.tokens);
    }

    nonZeroTokens.sort((a, b) => a - b);
    const quantile = (q: number) => {
      if (nonZeroTokens.length === 0) return 1;
      const idx = Math.min(nonZeroTokens.length - 1, Math.floor(nonZeroTokens.length * q));
      return nonZeroTokens[idx];
    };

    const q25 = quantile(0.25);
    const q50 = quantile(0.5);
    const q75 = quantile(0.75);
    const q93 = quantile(0.93);

    const heatmap: HeatmapCell[] = rawCells.map((c) => {
      let level: 0 | 1 | 2 | 3 | 4 | 5 = 0;
      if (c.tokens > 0 || c.turns > 0) {
        if (nonZeroTokens.length >= 6 && c.tokens >= q93 && c.tokens > q75) level = 5; // Magenta peak
        else if (c.tokens >= q75) level = 4; // Deep emerald
        else if (c.tokens >= q50) level = 3; // Light emerald
        else if (c.tokens >= q25) level = 2; // Deep purple
        else level = 1; // Light purple
      }
      return { ...c, level };
    });

    return {
      todayTokens,
      totalTokens,
      cacheHitRate,
      totalTurns,
      heatmap,
      activeDays: nonZeroTokens.length,
      updatedAt: new Date().toISOString(),
    };
  }

  public async listConversations(runningIds: Set<string>, limit = 200): Promise<ConversationSummaryItem[]> {
    const transcripts = this.scanAllTranscripts();
    const summaries = await this.fetchSqliteSummaries();

    // Map normalized workspace path -> canonical custom project display name (e.g. c:\projects\my-app -> MyApp)
    const wsNameMap = new Map<string, string>();
    for (const row of summaries.values()) {
      const ws = parseWorkspaceUri(row.workspace_uris || '');
      const key = normalizeWorkspaceKey(ws);
      if (key && isMeaningfulProjectName(row.project_name)) {
        wsNameMap.set(key, row.project_name.trim());
      }
    }

    const items: ConversationSummaryItem[] = [];
    const seenIds = new Set<string>();

    for (const t of transcripts) {
      const sql = summaries.get(t.conversationId);
      // Skip subagent child conversations so the main list stays crisp
      if (sql && sql.parent_conversation_id) continue;

      seenIds.add(t.conversationId);
      const override = this.metaOverrides[t.conversationId] || {};
      if (override.deleted) continue;
      const workspacePath = override.workspacePath !== undefined
        ? override.workspacePath
        : parseWorkspaceUri(sql?.workspace_uris || '');
      const normWsKey = normalizeWorkspaceKey(workspacePath);
      const isOutsideProject = !normWsKey && (override.workspacePath === '' || !sql?.project_id || sql.project_id === 'outside-of-project');
      const isProject = !isOutsideProject && Boolean(normWsKey || (sql?.project_name && isMeaningfulProjectName(sql.project_name)));
      const projectKey = isProject ? normWsKey || sql?.project_id || 'project' : '__standalone__';
      const canonicalProjectName = isProject
        ? wsNameMap.get(normWsKey) || deriveProjectName(workspacePath, sql?.project_name || '')
        : '';

      const title =
        override.title ||
        sql?.title ||
        t.firstUserText.slice(0, 48) ||
        `会话 ${t.conversationId.slice(0, 8)}`;
      const preview =
        t.lastPreviewText ||
        (sql?.preview ? cleanPreviewText(cleanUserContent(sql.preview)) : '') ||
        '点击查看完整对话记录';
      const model = override.model || t.lastModel || 'gemini-4-neon-high';

      items.push({
        id: t.conversationId,
        source: override.source || t.source,
        title,
        isProject,
        projectKey,
        projectName: canonicalProjectName,
        workspacePath,
        preview,
        model,
        modelFamily: detectModelFamily(model),
        updatedAt: t.lastAt,
        createdAt: t.firstAt,
        turnCount: t.turns,
        totalTokens: t.totalInput + t.totalCacheRead + t.totalOutput,
        unreadCount: override.unreadCount || 0,
        pinned: Boolean(override.pinned),
        archived: Boolean(override.archived),
        isRunning: runningIds.has(t.conversationId),
      });
    }

    // Include newly initiated or metadata-tracked conversations not yet flushed to transcript
    for (const [cid, override] of Object.entries(this.metaOverrides)) {
      if (seenIds.has(cid) || override.deleted) continue;
      if (!override.title && !runningIds.has(cid)) continue;
      const model = override.model || 'gemini-4-neon-high';
      const workspacePath = override.workspacePath || '';
      const normWsKey = normalizeWorkspaceKey(workspacePath);
      const isProject = Boolean(normWsKey);
      items.push({
        id: cid,
        source: override.source || 'cli',
        title: override.title || '新对话',
        isProject,
        projectKey: isProject ? normWsKey : '__standalone__',
        projectName: isProject ? wsNameMap.get(normWsKey) || deriveProjectName(workspacePath, '') : '',
        workspacePath,
        preview: runningIds.has(cid) ? '正在执行任务...' : '已就绪，发送消息开启对话',
        model,
        modelFamily: detectModelFamily(model),
        updatedAt: override.lastKnownReplyAt || new Date().toISOString(),
        createdAt: override.lastKnownReplyAt || new Date().toISOString(),
        turnCount: 0,
        totalTokens: 0,
        unreadCount: override.unreadCount || 0,
        pinned: Boolean(override.pinned),
        archived: Boolean(override.archived),
        isRunning: runningIds.has(cid),
      });
    }

    items.sort((a, b) => {
      if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });

    return items.slice(0, limit);
  }

  public buildProjectGroups(conversations: ConversationSummaryItem[]): ProjectGroupSummary[] {
    const map = new Map<string, ProjectGroupSummary>();
    for (const c of conversations) {
      if (c.archived || !c.isProject || !c.projectKey || c.projectKey === '__standalone__') continue;
      const existing = map.get(c.projectKey);
      if (!existing) {
        map.set(c.projectKey, {
          key: c.projectKey,
          name: c.projectName || path.basename(c.workspacePath) || '未命名项目',
          workspacePath: c.workspacePath,
          count: 1,
          unreadCount: c.unreadCount,
          runningCount: c.isRunning ? 1 : 0,
          lastUpdatedAt: c.updatedAt,
        });
      } else {
        existing.count += 1;
        existing.unreadCount += c.unreadCount;
        if (c.isRunning) existing.runningCount += 1;
        if (new Date(c.updatedAt).getTime() > new Date(existing.lastUpdatedAt).getTime()) {
          existing.lastUpdatedAt = c.updatedAt;
        }
        if (!existing.workspacePath && c.workspacePath) {
          existing.workspacePath = c.workspacePath;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if ((a.runningCount > 0) !== (b.runningCount > 0)) return a.runningCount > 0 ? -1 : 1;
      return new Date(b.lastUpdatedAt).getTime() - new Date(a.lastUpdatedAt).getTime();
    });
  }

  public findTranscriptFile(conversationId: string): { filePath: string; source: 'cli' | 'desktop' } | null {
    // Sanitize ID to prevent path traversal
    if (!/^[a-zA-Z0-9_-]{6,80}$/.test(conversationId)) return null;
    // Prefer desktop (`antigravity`) first when both exist so PC Desktop stays the canonical store
    const orderedRoots = [...this.getBrainRoots()].sort((a, b) =>
      a.source === b.source ? 0 : a.source === 'desktop' ? -1 : 1,
    );
    for (const root of orderedRoots) {
      const candidate = path.join(root.dir, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(candidate)) {
        return { filePath: candidate, source: root.source };
      }
    }
    return null;
  }

  public findConversationStore(conversationId: string): 'desktop' | 'cli' | null {
    if (!/^[a-zA-Z0-9_-]{6,80}$/.test(conversationId)) return null;
    const home = os.homedir();
    const desktopDb = path.join(home, '.gemini', 'antigravity', 'conversations', `${conversationId}.db`);
    const desktopTranscript = path.join(
      home,
      '.gemini',
      'antigravity',
      'brain',
      conversationId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    if (fs.existsSync(desktopDb) || fs.existsSync(desktopTranscript)) {
      return 'desktop';
    }
    const cliDb = path.join(home, '.gemini', 'antigravity-cli', 'conversations', `${conversationId}.db`);
    const cliTranscript = path.join(
      home,
      '.gemini',
      'antigravity-cli',
      'brain',
      conversationId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    if (fs.existsSync(cliDb) || fs.existsSync(cliTranscript)) {
      return 'cli';
    }
    return null;
  }

  public async getConversationDetail(
    conversationId: string,
    runningIds: Set<string>,
  ): Promise<{ summary: ConversationSummaryItem; messages: ParsedChatMessage[] } | null> {
    const found = this.findTranscriptFile(conversationId);
    const summaries = await this.fetchSqliteSummaries();
    const sql = summaries.get(conversationId);
    const override = this.metaOverrides[conversationId] || {};

    if (!found && !override.title && !runningIds.has(conversationId)) {
      return null;
    }

    const messages: ParsedChatMessage[] = [];
    let lastModel = override.model || 'gemini-4-neon-high';
    let firstAt = new Date().toISOString();
    let lastAt = firstAt;
    let totalTokens = 0;

    if (found) {
      const raw = fs.readFileSync(found.filePath, 'utf-8');
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line || line[0] !== '{') continue;
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        const stepIndex = typeof obj.step_index === 'number' ? obj.step_index : i;
        const type = String(obj.type || '');
        const createdAt = typeof obj.created_at === 'string' ? obj.created_at : lastAt;
        if (i === 0) firstAt = createdAt;
        lastAt = createdAt;

        if (typeof obj.model === 'string' && obj.model) lastModel = obj.model;

        const inTok = typeof obj.input_tokens === 'number' ? obj.input_tokens : 0;
        const cacheTok = typeof obj.cache_read_tokens === 'number' ? obj.cache_read_tokens : 0;
        const outTok = typeof obj.output_tokens === 'number' ? obj.output_tokens : 0;
        totalTokens += inTok + cacheTok + outTok;

        if (type === 'USER_INPUT') {
          const rawStr = String(obj.content || '');
          const attachments = extractAttachmentsFromUserContent(rawStr);
          const content = cleanUserContent(rawStr);
          if (!content && attachments.length === 0) continue;
          messages.push({
            id: `${conversationId}-s${stepIndex}`,
            stepIndex,
            role: 'user',
            content,
            attachments: attachments.length > 0 ? attachments : undefined,
            createdAt,
          });
        } else if (type === 'PLANNER_RESPONSE') {
          const content = String(obj.content || obj.response || '').trim();
          const thinking = typeof obj.thinking === 'string' ? obj.thinking.trim() : undefined;
          const toolCalls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];

          if (content || thinking) {
            messages.push({
              id: `${conversationId}-s${stepIndex}`,
              stepIndex,
              role: 'assistant',
              content,
              thinking: thinking || undefined,
              model: typeof obj.model === 'string' ? obj.model : lastModel,
              createdAt,
              usage:
                inTok + cacheTok + outTok > 0
                  ? { inputTokens: inTok, cacheReadTokens: cacheTok, outputTokens: outTok }
                  : undefined,
            });
          }

          for (let j = 0; j < toolCalls.length; j++) {
            const tc = toolCalls[j] as Record<string, unknown>;
            messages.push({
              id: `${conversationId}-s${stepIndex}-tc${j}`,
              stepIndex,
              role: 'tool',
              content: '',
              toolName: String(tc.name || 'tool'),
              toolParams: tc.args ?? tc.arguments ?? tc.parameters,
              createdAt,
            });
          }
        } else if (type === 'TOOL_CALL' || type === 'RUN_COMMAND' || type === 'VIEW_FILE' || type === 'EDIT_FILE') {
          messages.push({
            id: `${conversationId}-s${stepIndex}`,
            stepIndex,
            role: 'tool',
            content: '',
            toolName: String(obj.tool_name || type.toLowerCase()),
            toolParams: obj.parameters ?? obj.args,
            toolOutput: typeof obj.content === 'string' ? obj.content.slice(0, 4000) : undefined,
            createdAt,
          });
        } else if (type === 'GENERIC' && typeof obj.content === 'string' && obj.content.trim()) {
          // Attach output to previous tool call if immediately following
          const prev = messages[messages.length - 1];
          if (prev && prev.role === 'tool' && !prev.toolOutput) {
            prev.toolOutput = obj.content.slice(0, 4000);
          }
        }
      }
    }

    const workspacePath =
      override.workspacePath !== undefined ? override.workspacePath : parseWorkspaceUri(sql?.workspace_uris || '');
    const normWsKey = normalizeWorkspaceKey(workspacePath);
    const isProject = Boolean(normWsKey || (sql?.project_name && sql.project_name.trim()));
    const firstUser = messages.find((m) => m.role === 'user')?.content || '';
    const title = override.title || sql?.title || firstUser.slice(0, 48) || `会话 ${conversationId.slice(0, 8)}`;

    const summary: ConversationSummaryItem = {
      id: conversationId,
      source: override.source || found?.source || 'cli',
      title,
      isProject,
      projectKey: isProject ? normWsKey || sql?.project_id || 'project' : '__standalone__',
      projectName: isProject ? deriveProjectName(workspacePath, sql?.project_name || '') : '',
      workspacePath,
      preview:
        cleanPreviewText(
          [...messages]
            .reverse()
            .find((m) => m.role === 'assistant' && m.content)
            ?.content ||
            firstUser ||
            '',
        ),
      model: lastModel,
      modelFamily: detectModelFamily(lastModel),
      updatedAt: lastAt,
      createdAt: firstAt,
      turnCount: messages.filter((m) => m.role === 'user' || m.role === 'assistant').length,
      totalTokens,
      unreadCount: override.unreadCount || 0,
      pinned: Boolean(override.pinned),
      archived: Boolean(override.archived),
      isRunning: runningIds.has(conversationId),
    };

    return { summary, messages };
  }
}
