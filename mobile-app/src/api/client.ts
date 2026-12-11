import type {
  ApkInfoResponse,
  AuthSessionItem,
  ChatAttachment,
  ChatMessage,
  ConversationSummary,
  DashboardData,
  FileInspectResponse,
  ModelFamily,
  ProjectGroupSummary,
  RunEvent,
  ServerNodeProfile,
  UsageSnapshot,
  UserInfo,
  WorkspaceBrowseResponse,
} from '../types';

const STORAGE_NODES = 'antilink.nodes.v1';
const STORAGE_ACTIVE_NODE = 'antilink.activeNodeId.v1';
const STORAGE_AUTH_PREFIX = 'antilink.auth.v1.';

interface StoredAuth {
  accessToken: string;
  refreshToken: string;
  user: UserInfo;
}

function isNativeCapacitor(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
}

export function getDefaultNodes(): ServerNodeProfile[] {
  if (!isNativeCapacitor() && typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
    return [
      { id: 'current', name: '我的电脑', baseUrl: '', kind: 'local' },
      { id: 'vps-main', name: 'VPS 远程节点', baseUrl: 'https://anti.example.com', kind: 'vps' },
    ];
  }
  return [
    { id: 'vps-main', name: '我的电脑 (VPS)', baseUrl: 'https://anti.example.com', kind: 'vps' },
    { id: 'lan-home', name: '家里局域网', baseUrl: 'http://192.168.1.100:18789', kind: 'lan' },
  ];
}

export function loadNodes(): ServerNodeProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_NODES);
    if (raw) {
      const parsed = JSON.parse(raw) as ServerNodeProfile[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return getDefaultNodes();
}

export function saveNodes(nodes: ServerNodeProfile[]): void {
  localStorage.setItem(STORAGE_NODES, JSON.stringify(nodes));
}

export function loadActiveNodeId(nodes: ServerNodeProfile[]): string {
  const saved = localStorage.getItem(STORAGE_ACTIVE_NODE);
  if (saved && nodes.some((n) => n.id === saved)) return saved;
  return nodes[0].id;
}

export function saveActiveNodeId(id: string): void {
  localStorage.setItem(STORAGE_ACTIVE_NODE, id);
}

export function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  return trimmed;
}

export function loadStoredAuth(nodeId: string): StoredAuth | null {
  try {
    const raw = localStorage.getItem(STORAGE_AUTH_PREFIX + nodeId);
    if (!raw) return null;
    return JSON.parse(raw) as StoredAuth;
  } catch {
    return null;
  }
}

export function saveStoredAuth(nodeId: string, auth: StoredAuth | null): void {
  if (!auth) {
    localStorage.removeItem(STORAGE_AUTH_PREFIX + nodeId);
  } else {
    localStorage.setItem(STORAGE_AUTH_PREFIX + nodeId, JSON.stringify(auth));
  }
}

export class ApiClient {
  private node: ServerNodeProfile;
  private auth: StoredAuth | null;
  private onAuthExpired?: () => void;

  constructor(node: ServerNodeProfile, onAuthExpired?: () => void) {
    this.node = node;
    this.auth = loadStoredAuth(node.id);
    this.onAuthExpired = onAuthExpired;
  }

  public getNode(): ServerNodeProfile {
    return this.node;
  }

  public getAuth(): StoredAuth | null {
    return this.auth;
  }

  public setAuth(next: StoredAuth | null): void {
    this.auth = next;
    saveStoredAuth(this.node.id, next);
  }

  private url(path: string): string {
    const base = normalizeBaseUrl(this.node.baseUrl);
    return base ? `${base}${path}` : path;
  }

  public resolveUrl(pathOrUrl: string): string {
    if (!pathOrUrl) return '';
    if (/^https?:\/\//i.test(pathOrUrl) || pathOrUrl.startsWith('blob:') || pathOrUrl.startsWith('data:')) {
      return pathOrUrl;
    }
    const base = normalizeBaseUrl(this.node.baseUrl);
    if (base) return `${base}${pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`}`;
    return pathOrUrl;
  }

  public buildWsUrl(): string {
    const token = this.auth?.accessToken || '';
    const base = normalizeBaseUrl(this.node.baseUrl);
    if (base) {
      const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
      return `${wsBase}/ws?token=${encodeURIComponent(token)}`;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
  }

  private async request<T>(path: string, init: RequestInit = {}, allowRefresh = true): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    };
    if (this.auth?.accessToken) {
      headers.Authorization = `Bearer ${this.auth.accessToken}`;
    }

    const res = await fetch(this.url(path), { ...init, headers });

    if (res.status === 401 && allowRefresh && this.auth?.refreshToken) {
      const refreshed = await this.tryRefresh();
      if (refreshed) {
        return this.request<T>(path, init, false);
      }
      this.setAuth(null);
      this.onAuthExpired?.();
    }

    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { error: text || `HTTP ${res.status}` };
    }

    if (!res.ok) {
      const err = new Error(String(json.error || `请求失败 (${res.status})`)) as Error & {
        status?: number;
        code?: string;
      };
      err.status = res.status;
      err.code = typeof json.code === 'string' ? json.code : undefined;
      throw err;
    }

    return json as T;
  }

  private async tryRefresh(): Promise<boolean> {
    if (!this.auth?.refreshToken) return false;
    try {
      const res = await fetch(this.url('/api/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: this.auth.refreshToken }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as StoredAuth;
      if (data.accessToken && data.refreshToken) {
        this.setAuth(data);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  public health() {
    return this.request<{
      ok: boolean;
      hostName: string;
      needsBootstrap: boolean;
      canBootstrapHere: boolean;
      tunnel: { state: string; nodeId: string };
    }>('/api/health', {}, false);
  }

  public async bootstrap(username: string, password: string, displayName: string) {
    const data = await this.request<StoredAuth>(
      '/api/auth/bootstrap',
      {
        method: 'POST',
        body: JSON.stringify({ username, password, displayName, deviceName: detectDeviceName() }),
      },
      false,
    );
    this.setAuth(data);
    return data;
  }

  public async login(username: string, password: string, totpCode?: string) {
    const data = await this.request<StoredAuth>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({
          username,
          password,
          totpCode: totpCode || undefined,
          deviceName: detectDeviceName(),
        }),
      },
      false,
    );
    this.setAuth(data);
    return data;
  }

  public async logout() {
    try {
      await this.request('/api/auth/logout', { method: 'POST' }, false);
    } catch {
      // ignore
    } finally {
      this.setAuth(null);
    }
  }

  public getMe() {
    return this.request<UserInfo>('/api/auth/me');
  }

  public updateDisplayName(displayName: string) {
    return this.request<UserInfo>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    });
  }

  public changePassword(currentPassword: string, newPassword: string) {
    return this.request<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  }

  public beginTotpSetup() {
    return this.request<{ secret: string; otpauthUrl: string }>('/api/auth/totp/setup', { method: 'POST' });
  }

  public confirmTotp(code: string) {
    return this.request<{ ok: boolean; totpEnabled: boolean }>('/api/auth/totp/confirm', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  }

  public disableTotp(password: string) {
    return this.request<{ ok: boolean; totpEnabled: boolean }>('/api/auth/totp/disable', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  }

  public listSessions() {
    return this.request<{ sessions: AuthSessionItem[] }>('/api/auth/sessions');
  }

  public revokeSession(sessionId: string) {
    return this.request<{ ok: boolean }>(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  }

  public getDashboard(refresh = false) {
    return this.request<DashboardData>(`/api/dashboard${refresh ? '?refresh=1' : ''}`);
  }

  public getModels(refresh = false) {
    return this.request<{ models: ModelFamily[] }>(`/api/models${refresh ? '?refresh=1' : ''}`);
  }

  public getUsage(refresh = false) {
    return this.request<{ usage: UsageSnapshot }>(`/api/usage${refresh ? '?refresh=1' : ''}`);
  }

  public listConversations(limit = 200) {
    return this.request<{
      conversations: ConversationSummary[];
      projects?: ProjectGroupSummary[];
      usage: UsageSnapshot;
      runs: DashboardData['runs'];
      unreadTotal: number;
    }>(`/api/conversations?limit=${limit}`);
  }

  public getConversation(id: string) {
    return this.request<{
      summary: ConversationSummary;
      messages: ChatMessage[];
      activeRunId: string | null;
      activeRunPrompt?: string | null;
      activeRunAttachments?: ChatAttachment[];
      activeRunStartedAt?: string | null;
      activeRunEvents: RunEvent[];
      canRollbackLastTurn?: boolean;
    }>(`/api/conversations/${encodeURIComponent(id)}`);
  }

  public patchConversation(
    id: string,
    patch: {
      title?: string;
      pinned?: boolean;
      archived?: boolean;
      workspacePath?: string;
      markRead?: boolean;
      unreadCount?: number;
      model?: string;
      effort?: string;
    },
  ) {
    return this.request<{ ok: boolean }>(`/api/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  public deleteConversation(id: string, purgeLocal = false) {
    return this.request<{ ok: boolean; purgedCli?: boolean }>(
      `/api/conversations/${encodeURIComponent(id)}${purgeLocal ? '?purgeLocal=1' : ''}`,
      { method: 'DELETE' },
    );
  }

  public sendMessage(
    conversationId: string,
    payload: {
      prompt: string;
      model: string;
      effort?: string;
      mode: 'auto' | 'accept-edits' | 'plan';
      workspacePath: string;
      replaceLastTurn?: boolean;
      attachments?: Array<{ name: string; path: string; mimeType?: string; size?: number }>;
    },
  ) {
    return this.request<{
      runId: string;
      conversationId: string;
      model: string;
      effort: string;
      mode: string;
      workspacePath: string;
      startedAt: string;
      rolledBack?: boolean;
      replacedConversationId?: string | null;
      canRollbackLastTurn?: boolean;
    }>(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public abortRun(runId: string) {
    return this.request<{ ok: boolean; runId?: string; conversationId?: string | null }>(
      `/api/runs/${encodeURIComponent(runId)}/abort`,
      {
        method: 'POST',
      },
    );
  }

  public getRunEvents(runId: string, afterSeq = 0) {
    return this.request<{ runId: string; conversationId: string; status: string; events: RunEvent[] }>(
      `/api/runs/${encodeURIComponent(runId)}/events?afterSeq=${afterSeq}`,
    );
  }

  public browseWorkspaces(dir?: string) {
    const q = dir ? `?dir=${encodeURIComponent(dir)}` : '';
    return this.request<WorkspaceBrowseResponse>(`/api/workspaces${q}`);
  }

  public async uploadFileChunked(
    blob: Blob,
    filename: string,
    mimeType: string,
    onProgress?: (pct: number) => void,
  ): Promise<ChatAttachment> {
    const CHUNK_BYTES = 1200 * 1024; // ~1.2MB raw -> ~1.6MB base64 JSON (fast & safe under 5MB VPS limit)
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const totalChunks = Math.max(1, Math.ceil(bytes.length / CHUNK_BYTES));
    const uploadId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

    let completed = 0;
    let finalFile: ChatAttachment | null = null;

    const sendChunk = async (chunkIndex: number) => {
      const start = chunkIndex * CHUNK_BYTES;
      const end = Math.min(bytes.length, start + CHUNK_BYTES);
      const slice = bytes.subarray(start, end);
      const dataBase64 = uint8ToBase64(slice);

      const res = await this.request<{
        done: boolean;
        file?: ChatAttachment;
      }>('/api/files/upload-chunk', {
        method: 'POST',
        body: JSON.stringify({
          uploadId,
          chunkIndex,
          totalChunks,
          filename,
          mimeType,
          dataBase64,
        }),
      });
      completed += 1;
      onProgress?.(Math.min(99, Math.round((completed / totalChunks) * 100)));
      if (res.done && res.file) {
        finalFile = res.file;
      }
    };

    if (totalChunks === 1) {
      await sendChunk(0);
    } else {
      // Upload chunks with 2-way parallelism, keeping final chunk last so assembly happens cleanly once
      const indices = Array.from({ length: totalChunks - 1 }, (_, i) => i);
      let cursor = 0;
      const workers = Array.from({ length: Math.min(2, indices.length) }, async () => {
        while (cursor < indices.length) {
          const idx = indices[cursor++];
          await sendChunk(idx);
        }
      });
      await Promise.all(workers);
      await sendChunk(totalChunks - 1);
    }

    onProgress?.(100);
    if (!finalFile) {
      throw new Error('文件上传未能完成组装，请重试');
    }
    return finalFile;
  }

  public signFile(filePath: string, workspacePath?: string) {
    return this.request<FileInspectResponse>('/api/files/sign', {
      method: 'POST',
      body: JSON.stringify({ path: filePath, workspacePath }),
    });
  }

  public getLatestApkInfo() {
    return this.request<ApkInfoResponse>('/api/app/apk-info');
  }

  public reloadHost() {
    return this.request<{ ok: boolean; running: number; message: string }>('/api/host/reload', {
      method: 'POST',
    });
  }

  public getDesktopSyncSettings() {
    return this.request<{ autoRefreshDesktop: boolean }>('/api/desktop/sync-settings');
  }

  public updateDesktopSyncSettings(autoRefreshDesktop: boolean) {
    return this.request<{ autoRefreshDesktop: boolean }>('/api/desktop/sync-settings', {
      method: 'PATCH',
      body: JSON.stringify({ autoRefreshDesktop }),
    });
  }

  public refreshDesktopApp(force = false) {
    return this.request<{ ok: boolean; refreshed: boolean; message: string }>('/api/desktop/refresh', {
      method: 'POST',
      body: JSON.stringify({ force }),
    });
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function detectDeviceName(): string {
  const ua = navigator.userAgent || '';
  if (/SM-F9/i.test(ua) || /Fold/i.test(ua)) return 'Android 折叠屏设备';
  if (/Android/i.test(ua)) return 'Android 手机';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  return '桌面浏览器';
}

export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}G`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatRelativeTime(iso: string): string {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatResetTime(iso: string | null): string {
  if (!iso) return '未开始计时';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return iso;
  const diffMin = Math.round((ts - Date.now()) / 60000);
  if (diffMin <= 0) return '即将重置';
  if (diffMin < 60) return `${diffMin} 分钟后重置`;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  if (h < 24) return `${h} 小时 ${m} 分钟后重置`;
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时后重置`;
}
