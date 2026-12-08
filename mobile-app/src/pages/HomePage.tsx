import React, { useState } from 'react';
import {
  ChevronDown,
  MessageSquareMore,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sun,
} from 'lucide-react';
import type {
  ConversationSummary,
  DashboardData,
  ProjectGroupSummary,
  ServerNodeProfile,
  ThemeMode,
  UsageSnapshot,
  UserInfo,
} from '../types';
import { ConversationGroupsView } from '../components/ConversationGroupsView';
import { FloatingBotDock } from '../components/FloatingBotDock';
import { HeatmapCard } from '../components/HeatmapCard';

interface HomePageProps {
  dashboard: DashboardData | null;
  conversations: ConversationSummary[];
  projects?: ProjectGroupSummary[];
  usage: UsageSnapshot | null;
  user: UserInfo | null;
  activeNode: ServerNodeProfile;
  selectedConversationId?: string;
  wsConnected: boolean;
  theme: ThemeMode;
  loading: boolean;
  onToggleTheme: () => void;
  onRefresh: () => Promise<void>;
  onOpenNodeSwitcher: () => void;
  onOpenSettings: () => void;
  onOpenConversation: (item: ConversationSummary) => void;
  onNewChat: (workspacePath?: string) => void;
  onSwipeDelete: (item: ConversationSummary) => void;
  onSwipeArchive: (item: ConversationSummary) => void;
  onLongPressConversation: (item: ConversationSummary) => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  dashboard,
  conversations,
  projects,
  usage,
  user,
  activeNode,
  selectedConversationId,
  wsConnected,
  theme,
  loading,
  onToggleTheme,
  onRefresh,
  onOpenNodeSwitcher,
  onOpenSettings,
  onOpenConversation,
  onNewChat,
  onSwipeDelete,
  onSwipeArchive,
  onLongPressConversation,
}) => {
  const [refreshing, setRefreshing] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const running = dashboard?.runs.running ?? 0;
  const maxRuns = dashboard?.runs.max ?? 4;
  const unreadTotal = dashboard?.unreadTotal ?? 0;

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="home-pane">
      {/* Top Header */}
      <header className="home-header">
        <div className="brand-group">
          <span className="brand-title">AntiLink</span>
          <button type="button" className="host-pill" onClick={onOpenNodeSwitcher}>
            <span className={`status-dot ${wsConnected ? '' : 'warn'}`} />
            <span>{dashboard?.host.name || activeNode.name}</span>
            <ChevronDown size={13} color="var(--text-muted)" />
          </button>
        </div>

        <div className="header-actions">
          <button
            type="button"
            className="icon-circle-btn"
            aria-label="切换深浅主题"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          <button type="button" className="user-pill" onClick={onOpenSettings}>
            <span className="user-avatar">
              {(user?.displayName || user?.username || 'A').slice(0, 1).toUpperCase()}
            </span>
            <span className="user-pill-name">{user?.displayName || user?.username || '账号'}</span>
          </button>
        </div>
      </header>

      <main className="home-scroll">
        {/* Telemetry Heatmap + 4 KPI Card */}
        <HeatmapCard telemetry={dashboard?.telemetry || null} loading={loading} />

        {/* Conversations Section Header (clean, without dead list/grid toggle) */}
        <div className="section-bar">
          <div className="section-left">
            <MessageSquareMore size={18} color="var(--accent)" />
            <span className="section-title">对话</span>
            <button
              type="button"
              className="add-circle-btn"
              aria-label="新建 Antigravity 对话"
              onClick={() => onNewChat()}
            >
              <Plus size={15} strokeWidth={2.6} />
            </button>
          </div>

          <div className="section-right">
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              aria-label="搜索项目或对话"
              style={{
                color: searchOpen ? 'var(--accent-text)' : 'var(--text-muted)',
                display: 'inline-flex',
                padding: 4,
              }}
            >
              <Search size={15} />
            </button>
            <button
              type="button"
              onClick={handleRefresh}
              aria-label="刷新统计与会话"
              style={{ color: 'var(--text-muted)', display: 'inline-flex', padding: 4 }}
            >
              <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
            </button>
            <span className={`running-badge ${running > 0 ? 'active' : ''}`}>
              运行中 {running}/{maxRuns}
            </span>
          </div>
        </div>

        {/* Antigravity-style Grouped Projects + Standalone Conversations */}
        {conversations.length === 0 ? (
          <div
            style={{
              background: 'var(--bg-card)',
              border: '1px solid var(--border-card)',
              borderRadius: 20,
              padding: '34px 20px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <div style={{ fontSize: 14, color: 'var(--text-secondary)' }}>
              {loading ? '正在同步本地 Antigravity 项目与对话记录...' : '暂无历史对话，点击下方按钮立即远程指挥 Antigravity'}
            </div>
            {!loading && (
              <button
                type="button"
                className="primary-btn"
                style={{ width: 'auto', padding: '0 22px', height: 40, fontSize: 13.5 }}
                onClick={() => onNewChat()}
              >
                <Plus size={15} />
                开启首个远程对话
              </button>
            )}
          </div>
        ) : (
          <ConversationGroupsView
            conversations={conversations}
            serverProjects={projects}
            usage={usage}
            selectedConversationId={selectedConversationId}
            searchOpen={searchOpen}
            onSearchClose={() => setSearchOpen(false)}
            onOpenConversation={onOpenConversation}
            onNewChatInWorkspace={(ws) => onNewChat(ws)}
            onSwipeDelete={onSwipeDelete}
            onSwipeArchive={onSwipeArchive}
            onLongPress={onLongPressConversation}
            onQuotaClick={onOpenSettings}
          />
        )}
      </main>

      {/* Bottom-Right Floating Robot Dock */}
      <FloatingBotDock
        unreadTotal={unreadTotal}
        runningCount={running}
        conversations={conversations.filter((c) => !c.archived)}
        onOpenConversation={onOpenConversation}
        onNewChat={() => onNewChat()}
      />
    </div>
  );
};
