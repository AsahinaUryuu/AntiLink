export type ThemeMode = 'dark' | 'light';

export interface ServerNodeProfile {
  id: string;
  name: string;
  baseUrl: string; // e.g. https://anti.yourdomain.com or http://192.168.1.10:18789 or "" for same-origin
  kind: 'vps' | 'lan' | 'local';
}

export interface UserInfo {
  id: string;
  username: string;
  displayName: string;
  totpEnabled: boolean;
  sessionId?: string;
}

export interface AuthSessionItem {
  id: string;
  deviceName: string;
  ip: string;
  userAgent: string;
  createdAt: string;
  lastActiveAt: string;
  current: boolean;
}

export interface HeatmapCell {
  date: string;
  weekday: number;
  tokens: number;
  turns: number;
  level: 0 | 1 | 2 | 3 | 4 | 5;
}

export interface TelemetryStats {
  todayTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  totalTurns: number;
  heatmap: HeatmapCell[];
  activeDays: number;
  updatedAt: string;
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
}

export interface DashboardData {
  host: {
    name: string;
    hostname: string;
    platform: string;
    defaultWorkspace: string;
    online: boolean;
    tunnel: {
      state: string;
      relayUrl: string;
      nodeId: string;
      lastError: string;
    };
  };
  telemetry: TelemetryStats;
  usage: UsageSnapshot;
  runs: {
    running: number;
    max: number;
    activeRuns: Array<{ runId: string; conversationId: string; model: string; startedAt: string }>;
  };
  unreadTotal: number;
}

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

export interface ProjectGroupSummary {
  key: string;
  name: string;
  workspacePath: string;
  count: number;
  unreadCount: number;
  runningCount: number;
  lastUpdatedAt: string;
}

export interface ConversationSummary {
  id: string;
  source: 'cli' | 'desktop';
  title: string;
  isProject?: boolean;
  projectKey?: string;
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
  archived?: boolean;
  isRunning: boolean;
}

export interface ChatMessage {
  id: string;
  stepIndex: number;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  thinking?: string;
  toolName?: string;
  toolParams?: unknown;
  toolOutput?: string;
  durationSeconds?: number;
  model?: string;
  createdAt: string;
  streaming?: boolean;
  usage?: {
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
  };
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

export interface WorkspaceBrowseResponse {
  currentDir: string;
  parentDir: string;
  drives: string[];
  recent: string[];
  folders: Array<{ name: string; path: string }>;
}
