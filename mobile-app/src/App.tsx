import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import {
  ApiClient,
  loadActiveNodeId,
  loadNodes,
  saveActiveNodeId,
  saveNodes,
} from './api/client';
import type {
  ConversationSummary,
  DashboardData,
  ModelFamily,
  ProjectGroupSummary,
  RunEvent,
  ServerNodeProfile,
  ThemeMode,
  UsageSnapshot,
  UserInfo,
} from './types';
import { AccountSettingsSheet } from './components/AccountSettingsSheet';
import { ConversationActionSheet } from './components/ConversationActionSheet';
import { LoginView } from './components/LoginView';
import { NodeSwitcherSheet } from './components/NodeSwitcherSheet';
import { ChatPage, type FoldableSplitMode } from './pages/ChatPage';
import { HomePage } from './pages/HomePage';

const STORAGE_THEME = 'antilink.theme.v1';
const STORAGE_SPLIT = 'antilink.splitMode.v1';

function loadInitialTheme(): ThemeMode {
  const saved = localStorage.getItem(STORAGE_THEME);
  if (saved === 'dark' || saved === 'light') return saved;
  return 'dark';
}

function loadInitialSplitMode(): FoldableSplitMode {
  const saved = localStorage.getItem(STORAGE_SPLIT);
  if (saved === 'wide' || saved === 'crease' || saved === 'focus') return saved;
  return 'wide';
}

function useIsDualPane(): boolean {
  const [isDual, setIsDual] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 680 : false,
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 680px)');
    const sync = () => setIsDual(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    window.addEventListener('resize', sync);
    return () => {
      mq.removeEventListener('change', sync);
      window.removeEventListener('resize', sync);
    };
  }, []);

  return isDual;
}

interface ToastState {
  text: string;
  undoLabel?: string;
  onUndo?: () => void;
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(loadInitialTheme);
  const [splitMode, setSplitMode] = useState<FoldableSplitMode>(loadInitialSplitMode);
  const isDualPane = useIsDualPane();

  const [nodes, setNodes] = useState<ServerNodeProfile[]>(loadNodes);
  const [activeNodeId, setActiveNodeId] = useState<string>(() => loadActiveNodeId(loadNodes()));

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === activeNodeId) || nodes[0],
    [nodes, activeNodeId],
  );

  const [authTick, setAuthTick] = useState(0);
  const api = useMemo(
    () =>
      new ApiClient(activeNode, () => {
        setUser(null);
        setAuthTick((t) => t + 1);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeNode, authTick],
  );

  const [user, setUser] = useState<UserInfo | null>(() => api.getAuth()?.user || null);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [projects, setProjects] = useState<ProjectGroupSummary[]>([]);
  const [models, setModels] = useState<ModelFamily[]>([]);
  const [usage, setUsage] = useState<UsageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);

  const [screen, setScreen] = useState<'home' | 'chat'>('home');
  const [activeConversationId, setActiveConversationId] = useState<string>('new');
  const [draftWorkspace, setDraftWorkspace] = useState<string | undefined>(undefined);
  const [nodeSheetOpen, setNodeSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Action sheet (long-press menu / left-swipe delete confirmation)
  const [actionTarget, setActionTarget] = useState<{ item: ConversationSummary; mode: 'menu' | 'delete' } | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [wsConnected, setWsConnected] = useState(false);
  const [latestRunEvent, setLatestRunEvent] = useState<RunEvent | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const userChoseNewRef = useRef<boolean>(false);

  const showToast = useCallback((next: ToastState) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast(next);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3800);
  }, []);

  const handleSplitModeChange = (mode: FoldableSplitMode) => {
    setSplitMode(mode);
    localStorage.setItem(STORAGE_SPLIT, mode);
  };

  // Sync theme attribute & Android native StatusBar
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_THEME, theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0F1117' : '#F4F5FA');

    if (Capacitor.isNativePlatform()) {
      void StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light }).catch(() => {});
      void StatusBar.setBackgroundColor({ color: theme === 'dark' ? '#0F1117' : '#F4F5FA' }).catch(() => {});
    }
  }, [theme]);

  // Sync user when node changes
  useEffect(() => {
    const stored = api.getAuth();
    setUser(stored?.user || null);
    setDashboard(null);
    setConversations([]);
    setProjects([]);
    setScreen('home');
    setActiveConversationId('new');
    userChoseNewRef.current = false;
  }, [api]);

  const loadAllData = useCallback(
    async (refreshUsage = false) => {
      if (!api.getAuth()) return;
      setLoading(true);
      try {
        const [me, dash, convRes, modelRes] = await Promise.all([
          api.getMe(),
          api.getDashboard(refreshUsage),
          api.listConversations(200),
          api.getModels(false),
        ]);
        setUser(me);
        setDashboard(dash);
        setUsage(dash.usage);
        setConversations(convRes.conversations);
        setProjects(convRes.projects || []);
        setModels(modelRes.models);
      } catch {
        // Error handled inside ApiClient
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  // Auto-open the newest non-archived conversation in the right pane when unfolded
  useEffect(() => {
    const firstActive = conversations.find((c) => !c.archived);
    if (
      isDualPane &&
      activeConversationId === 'new' &&
      !userChoseNewRef.current &&
      firstActive
    ) {
      setActiveConversationId(firstActive.id);
    }
  }, [isDualPane, activeConversationId, conversations]);

  const userId = user?.id || null;

  useEffect(() => {
    if (userId) {
      void loadAllData(false);
    }
  }, [userId, loadAllData]);

  // WebSocket live event bus with exponential backoff reconnect
  useEffect(() => {
    if (!userId || !api.getAuth()?.accessToken) {
      setWsConnected(false);
      return;
    }

    let closed = false;
    let attempt = 0;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      const wsUrl = api.buildWsUrl();
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setWsConnected(true);
        const focusedId = (isDualPane || screen === 'chat') && activeConversationId !== 'new' ? activeConversationId : '';
        if (focusedId) {
          ws.send(JSON.stringify({ type: 'focus_conversation', conversationId: focusedId }));
        }
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25_000);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { event: string; data: unknown };
          if (msg.event === 'run_event') {
            setLatestRunEvent(msg.data as RunEvent);
          } else if (msg.event === 'run_finished' || msg.event === 'conversation_updated') {
            void loadAllData(false);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) clearInterval(pingTimer);
        if (!closed) {
          const delay = Math.min(20_000, 1000 * Math.pow(2, Math.min(attempt, 4)));
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, api]);

  // Inform server which conversation is focused
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      const focusedId = (isDualPane || screen === 'chat') && activeConversationId !== 'new' ? activeConversationId : '';
      ws.send(
        JSON.stringify({
          type: 'focus_conversation',
          conversationId: focusedId,
        }),
      );
    }
  }, [isDualPane, screen, activeConversationId]);

  // Android hardware back button handling
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const listener = CapApp.addListener('backButton', () => {
      if (actionTarget) {
        setActionTarget(null);
      } else if (settingsOpen) {
        setSettingsOpen(false);
      } else if (nodeSheetOpen) {
        setNodeSheetOpen(false);
      } else if (isDualPane && splitMode === 'focus') {
        handleSplitModeChange('wide');
      } else if (!isDualPane && screen === 'chat') {
        setScreen('home');
      } else {
        void CapApp.minimizeApp();
      }
    });
    return () => {
      void listener.then((h) => h.remove());
    };
  }, [isDualPane, splitMode, screen, settingsOpen, nodeSheetOpen, actionTarget]);

  const handleSaveNodes = (updated: ServerNodeProfile[]) => {
    setNodes(updated);
    saveNodes(updated);
  };

  const handleSelectNode = (id: string) => {
    setActiveNodeId(id);
    saveActiveNodeId(id);
  };

  const handleOpenConversation = (item: ConversationSummary) => {
    userChoseNewRef.current = false;
    setDraftWorkspace(undefined);
    setActiveConversationId(item.id);
    setScreen('chat');
  };

  const handleNewChat = (workspacePath?: string) => {
    userChoseNewRef.current = true;
    setDraftWorkspace(workspacePath);
    setActiveConversationId('new');
    setScreen('chat');
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
    setDashboard(null);
    setConversations([]);
    setProjects([]);
    setScreen('home');
    setActiveConversationId('new');
  };

  // Conversation management actions (Swipe / Long-press)
  const handleToggleArchive = async (item: ConversationSummary) => {
    const nextArchived = !item.archived;
    setConversations((prev) =>
      prev.map((c) => (c.id === item.id ? { ...c, archived: nextArchived, pinned: nextArchived ? false : c.pinned } : c)),
    );
    await api.patchConversation(item.id, { archived: nextArchived });
    showToast({
      text: nextArchived ? `已归档「${item.title.slice(0, 18)}」` : `已恢复「${item.title.slice(0, 18)}」`,
      undoLabel: '撤销',
      onUndo: () => {
        setConversations((prev) =>
          prev.map((c) => (c.id === item.id ? { ...c, archived: !nextArchived } : c)),
        );
        void api.patchConversation(item.id, { archived: !nextArchived }).then(() => loadAllData(false));
        setToast(null);
      },
    });
    void loadAllData(false);
  };

  const handleTogglePin = async (item: ConversationSummary) => {
    const nextPinned = !item.pinned;
    setConversations((prev) =>
      prev.map((c) => (c.id === item.id ? { ...c, pinned: nextPinned } : c)),
    );
    await api.patchConversation(item.id, { pinned: nextPinned });
    showToast({ text: nextPinned ? '已置顶该对话' : '已取消置顶' });
    void loadAllData(false);
  };

  const handleRename = async (item: ConversationSummary, newTitle: string) => {
    setConversations((prev) =>
      prev.map((c) => (c.id === item.id ? { ...c, title: newTitle } : c)),
    );
    await api.patchConversation(item.id, { title: newTitle });
    showToast({ text: `已重命名为「${newTitle.slice(0, 20)}」` });
    void loadAllData(false);
  };

  const handleToggleUnread = async (item: ConversationSummary) => {
    const nextUnread = item.unreadCount > 0 ? 0 : 1;
    setConversations((prev) =>
      prev.map((c) => (c.id === item.id ? { ...c, unreadCount: nextUnread } : c)),
    );
    await api.patchConversation(item.id, nextUnread === 0 ? { markRead: true } : { unreadCount: 1 });
    showToast({ text: nextUnread === 0 ? '已标为已读' : '已添加未读提醒' });
    void loadAllData(false);
  };

  const handleMoveWorkspace = async (item: ConversationSummary, workspacePath: string) => {
    await api.patchConversation(item.id, { workspacePath });
    showToast({ text: workspacePath ? '已移动到目标项目分组' : '已移至独立对话' });
    void loadAllData(false);
  };

  const handleConfirmDelete = async (item: ConversationSummary, purgeLocal: boolean) => {
    setConversations((prev) => prev.filter((c) => c.id !== item.id));
    if (activeConversationId === item.id) {
      const next = conversations.find((c) => c.id !== item.id && !c.archived);
      setActiveConversationId(next ? next.id : 'new');
      if (!isDualPane) setScreen('home');
    }
    await api.deleteConversation(item.id, purgeLocal);
    showToast({ text: `已删除「${item.title.slice(0, 18)}」` });
    void loadAllData(false);
  };

  const shellClass = !user
    ? 'app-shell single-pane'
    : isDualPane
      ? `app-shell dual-pane split-${splitMode}`
      : 'app-shell single-pane';

  const homeElement = (
    <HomePage
      dashboard={dashboard}
      conversations={conversations}
      projects={projects}
      usage={usage}
      user={user}
      activeNode={activeNode}
      selectedConversationId={isDualPane ? activeConversationId : undefined}
      wsConnected={wsConnected}
      theme={theme}
      loading={loading}
      onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      onRefresh={() => loadAllData(true)}
      onOpenNodeSwitcher={() => setNodeSheetOpen(true)}
      onOpenSettings={() => setSettingsOpen(true)}
      onOpenConversation={handleOpenConversation}
      onNewChat={handleNewChat}
      onSwipeDelete={(item) => setActionTarget({ item, mode: 'delete' })}
      onSwipeArchive={(item) => void handleToggleArchive(item)}
      onLongPressConversation={(item) => setActionTarget({ item, mode: 'menu' })}
    />
  );

  const chatElement = (
    <ChatPage
      api={api}
      conversationId={activeConversationId}
      conversations={conversations}
      projects={projects}
      models={models}
      usage={usage}
      defaultWorkspace={dashboard?.host.defaultWorkspace || ''}
      initialWorkspace={draftWorkspace}
      unreadTotal={dashboard?.unreadTotal || 0}
      latestRunEvent={latestRunEvent}
      wsConnected={wsConnected}
      isDualPane={isDualPane}
      splitMode={splitMode}
      onSplitModeChange={handleSplitModeChange}
      onBackHome={() => {
        setScreen('home');
        void loadAllData(false);
      }}
      onSelectConversation={(id) => {
        userChoseNewRef.current = id === 'new';
        if (id !== 'new') setDraftWorkspace(undefined);
        setActiveConversationId(id);
        setScreen('chat');
      }}
      onNewChatInWorkspace={handleNewChat}
      onLongPressConversation={(item) => setActionTarget({ item, mode: 'menu' })}
      onOpenSettings={() => setSettingsOpen(true)}
      onConversationChanged={() => void loadAllData(false)}
    />
  );

  return (
    <div className={shellClass}>
      {!user ? (
        <LoginView
          api={api}
          activeNode={activeNode}
          onOpenNodeSwitcher={() => setNodeSheetOpen(true)}
          onSuccess={() => {
            setUser(api.getAuth()?.user || null);
            void loadAllData(true);
          }}
        />
      ) : isDualPane ? (
        <>
          <aside className="split-master" aria-label="Antigravity 主控看板">
            {homeElement}
          </aside>
          <section className="split-detail" aria-label="Antigravity 远程对话">
            {chatElement}
          </section>
        </>
      ) : (
        <div className="single-pane-view">{screen === 'home' ? homeElement : chatElement}</div>
      )}

      <ConversationActionSheet
        item={actionTarget?.item || null}
        mode={actionTarget?.mode || 'menu'}
        projects={projects}
        onClose={() => setActionTarget(null)}
        onRename={handleRename}
        onTogglePin={handleTogglePin}
        onToggleArchive={handleToggleArchive}
        onToggleUnread={handleToggleUnread}
        onMoveWorkspace={handleMoveWorkspace}
        onConfirmDelete={handleConfirmDelete}
        onCopied={(text) => showToast({ text })}
      />

      <NodeSwitcherSheet
        open={nodeSheetOpen}
        nodes={nodes}
        activeNodeId={activeNode.id}
        onSelectNode={handleSelectNode}
        onSaveNodes={handleSaveNodes}
        onClose={() => setNodeSheetOpen(false)}
      />

      <AccountSettingsSheet
        open={settingsOpen}
        api={api}
        user={user}
        usage={usage}
        dashboard={dashboard}
        theme={theme}
        onThemeChange={setTheme}
        onRefreshUsage={async () => {
          const res = await api.getUsage(true);
          setUsage(res.usage);
        }}
        onUserUpdated={(u) => setUser(u)}
        onLogout={() => void handleLogout()}
        onClose={() => setSettingsOpen(false)}
      />

      {toast && (
        <div className="app-toast" role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.undoLabel && toast.onUndo && (
            <button type="button" className="app-toast-undo" onClick={toast.onUndo}>
              {toast.undoLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default App;
