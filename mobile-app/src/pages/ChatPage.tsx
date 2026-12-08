import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Columns2,
  Folder,
  Home,
  Loader2,
  Maximize2,
  MessagesSquare,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { formatTokenCount, type ApiClient } from '../api/client';
import type {
  ChatMessage,
  ConversationSummary,
  ModelFamily,
  ProjectGroupSummary,
  RunEvent,
  UsageSnapshot,
} from '../types';
import { AntiLogo } from '../components/AntiLogo';
import { ConversationGroupsView } from '../components/ConversationGroupsView';
import { MarkdownView } from '../components/MarkdownView';
import { findFamilyBySlug, ModelEffortSheet } from '../components/ModelEffortSheet';
import { WorkspacePickerSheet } from '../components/WorkspacePickerSheet';

export type FoldableSplitMode = 'wide' | 'crease' | 'focus';

interface ChatPageProps {
  api: ApiClient;
  conversationId: string; // 'new' or real ID
  conversations: ConversationSummary[];
  projects?: ProjectGroupSummary[];
  models: ModelFamily[];
  usage: UsageSnapshot | null;
  defaultWorkspace: string;
  initialWorkspace?: string;
  unreadTotal: number;
  latestRunEvent: RunEvent | null;
  wsConnected: boolean;
  isDualPane?: boolean;
  splitMode?: FoldableSplitMode;
  onSplitModeChange?: (mode: FoldableSplitMode) => void;
  onBackHome: () => void;
  onSelectConversation: (id: string) => void;
  onNewChatInWorkspace: (workspacePath?: string) => void;
  onLongPressConversation?: (item: ConversationSummary) => void;
  onOpenSettings: () => void;
  onConversationChanged: () => void;
}

const MODE_LABELS: Record<'auto' | 'accept-edits' | 'plan', string> = {
  auto: '自动执行',
  'accept-edits': '编辑模式',
  plan: '规划只读',
};

const QUICK_PROMPTS = [
  '总结当前项目的目录结构和最新改动',
  '检查 git status 和最近提交记录',
  '运行项目构建并排查报错',
];

export const ChatPage: React.FC<ChatPageProps> = ({
  api,
  conversationId,
  conversations,
  projects,
  models,
  usage,
  defaultWorkspace,
  initialWorkspace,
  unreadTotal,
  latestRunEvent,
  wsConnected,
  isDualPane = false,
  splitMode = 'wide',
  onSplitModeChange,
  onBackHome,
  onSelectConversation,
  onNewChatInWorkspace,
  onLongPressConversation,
  onOpenSettings,
  onConversationChanged,
}) => {
  const [activeConvId, setActiveConvId] = useState(conversationId);
  const [title, setTitle] = useState('新对话');
  const [workspacePath, setWorkspacePath] = useState(initialWorkspace !== undefined ? initialWorkspace : defaultWorkspace || '');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [selectedSlug, setSelectedSlug] = useState('gemini-4-neon-high');
  const [selectedEffort, setSelectedEffort] = useState('high');
  const [execMode, setExecMode] = useState<'auto' | 'accept-edits' | 'plan'>('auto');

  const [inputText, setInputText] = useState('');
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');

  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [workspaceSheetOpen, setWorkspaceSheetOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  const lastSeqRef = useRef<number>(0);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  // Sync prop conversationId -> state
  useEffect(() => {
    setActiveConvId(conversationId);
    setErrorBanner('');
    setActiveRunId(null);
    lastSeqRef.current = 0;

    if (conversationId === 'new') {
      setTitle('新对话');
      setWorkspacePath(initialWorkspace !== undefined ? initialWorkspace : defaultWorkspace || '');
      setMessages([]);
      return;
    }

    let cancelled = false;
    setLoadingDetail(true);
    api
      .getConversation(conversationId)
      .then((detail) => {
        if (cancelled) return;
        setTitle(detail.summary.title || '对话');
        if (detail.summary.workspacePath) setWorkspacePath(detail.summary.workspacePath);
        if (detail.summary.model) {
          const found = findFamilyBySlug(models, detail.summary.model);
          if (found.family) {
            setSelectedSlug(detail.summary.model);
            setSelectedEffort(found.effortKey);
          }
        }
        setMessages(detail.messages);
        if (detail.activeRunId) {
          setActiveRunId(detail.activeRunId);
          for (const evt of detail.activeRunEvents) {
            applyRunEvent(evt);
          }
        }
        void api.patchConversation(conversationId, { markRead: true }).catch(() => {});
      })
      .catch((err) => {
        if (!cancelled) setErrorBanner((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, initialWorkspace]);

  // Apply streaming run events with deduplication via monotonic seq
  const applyRunEvent = (evt: RunEvent) => {
    if (evt.seq <= lastSeqRef.current) return;
    lastSeqRef.current = evt.seq;

    if (evt.type === 'init') {
      if (evt.conversationId && activeConvId === 'new') {
        setActiveConvId(evt.conversationId);
      }
      if (evt.cwd) setWorkspacePath(evt.cwd);
      return;
    }

    if (evt.type === 'text_delta' || evt.type === 'thinking_delta') {
      const msgId = `stream-${evt.runId}-step-${evt.stepIndex ?? 0}`;
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === msgId);
        if (idx === -1) {
          return [
            ...prev,
            {
              id: msgId,
              stepIndex: evt.stepIndex ?? prev.length,
              role: 'assistant',
              content: evt.type === 'text_delta' ? evt.text || '' : '',
              thinking: evt.type === 'thinking_delta' ? evt.text || '' : undefined,
              model: selectedSlug,
              createdAt: evt.timestamp,
              streaming: true,
            },
          ];
        }
        const copy = [...prev];
        const cur = copy[idx];
        copy[idx] = {
          ...cur,
          content: evt.type === 'text_delta' ? cur.content + (evt.text || '') : cur.content,
          thinking:
            evt.type === 'thinking_delta'
              ? (cur.thinking || '') + (evt.text || '')
              : cur.thinking,
          streaming: true,
        };
        return copy;
      });
      return;
    }

    if (evt.type === 'tool_start' || evt.type === 'tool_done') {
      const toolId = `stream-${evt.runId}-tool-${evt.stepIndex ?? evt.seq}`;
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === toolId);
        const item: ChatMessage = {
          id: toolId,
          stepIndex: evt.stepIndex ?? prev.length,
          role: 'tool',
          content: '',
          toolName: evt.toolName || 'tool',
          toolParams: evt.toolParams,
          toolOutput: evt.toolOutput,
          durationSeconds: evt.durationSeconds,
          createdAt: evt.timestamp,
          streaming: evt.type === 'tool_start',
        };
        if (idx === -1) return [...prev, item];
        const copy = [...prev];
        copy[idx] = { ...copy[idx], ...item };
        return copy;
      });
      return;
    }

    if (evt.type === 'usage' && evt.usage) {
      const msgId = `stream-${evt.runId}-step-${evt.stepIndex ?? 0}`;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                streaming: false,
                usage: {
                  inputTokens: evt.usage!.inputTokens,
                  cacheReadTokens: evt.usage!.cacheReadTokens,
                  outputTokens: evt.usage!.outputTokens,
                },
              }
            : m,
        ),
      );
      return;
    }

    if (evt.type === 'done') {
      setActiveRunId(null);
      setSending(false);
      setMessages((prev) => {
        const finalized = prev.map((m) => (m.streaming ? { ...m, streaming: false } : m));
        // If no text_delta arrived but final result has text, append cleanly
        const hasAssistantText = finalized.some((m) => m.id.startsWith(`stream-${evt.runId}-step-`) && m.content.trim());
        if (!hasAssistantText && evt.text && evt.text.trim()) {
          finalized.push({
            id: `stream-${evt.runId}-final`,
            stepIndex: finalized.length,
            role: 'assistant',
            content: evt.text.trim(),
            model: selectedSlug,
            createdAt: evt.timestamp,
            usage: evt.usage
              ? {
                  inputTokens: evt.usage.inputTokens,
                  cacheReadTokens: evt.usage.cacheReadTokens,
                  outputTokens: evt.usage.outputTokens,
                }
              : undefined,
          });
        }
        return finalized;
      });
      if (evt.conversationId && !evt.conversationId.startsWith('pending-')) {
        setActiveConvId(evt.conversationId);
        onSelectConversation(evt.conversationId);
      }
      onConversationChanged();
      return;
    }

    if (evt.type === 'error') {
      setActiveRunId(null);
      setSending(false);
      setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      setErrorBanner(evt.error || '执行出错');
      onConversationChanged();
    }
  };

  // Receive live WS run events
  useEffect(() => {
    if (!latestRunEvent || !activeRunId) return;
    if (latestRunEvent.runId !== activeRunId) return;
    applyRunEvent(latestRunEvent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestRunEvent, activeRunId]);

  // Anti-message-swallowing catch-up whenever WS reconnects or app resumes during an active run
  useEffect(() => {
    if (!activeRunId) return;
    const catchUp = () => {
      api
        .getRunEvents(activeRunId, lastSeqRef.current)
        .then((res) => {
          for (const evt of res.events) applyRunEvent(evt);
        })
        .catch(() => {});
    };
    const timer = window.setInterval(catchUp, wsConnected ? 8000 : 2500);
    window.addEventListener('focus', catchUp);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', catchUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRunId, wsConnected]);

  // Auto-scroll on new content
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, activeRunId]);

  const handleSend = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? inputText).trim();
    if (!prompt || sending || activeRunId) return;

    setErrorBanner('');
    setInputText('');
    setSending(true);
    lastSeqRef.current = 0;

    // Optimistic user bubble
    const optimisticId = `local-user-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: optimisticId,
        stepIndex: prev.length,
        role: 'user',
        content: prompt,
        createdAt: new Date().toISOString(),
      },
    ]);

    if (title === '新对话') {
      setTitle(prompt.slice(0, 28));
    }

    try {
      const res = await api.sendMessage(activeConvId, {
        prompt,
        model: selectedSlug,
        effort: selectedEffort,
        mode: execMode,
        workspacePath: workspacePath || defaultWorkspace,
      });
      setActiveRunId(res.runId);
    } catch (err) {
      setSending(false);
      setErrorBanner((err as Error).message);
    }
  };

  const handleAbort = async () => {
    if (!activeRunId) return;
    try {
      await api.abortRun(activeRunId);
    } catch {
      // ignore
    }
  };

  const { family: activeFamily, effortLabel } = findFamilyBySlug(models, selectedSlug);
  const currentBucket = activeFamily?.provider === 'claude' ? usage?.claude : usage?.gemini;
  const currentQuota = currentBucket?.fiveHourRemaining ?? currentBucket?.weeklyRemaining ?? null;

  const isRunning = Boolean(activeRunId || sending);

  return (
    <div className="chat-page">
      {/* Top Bar (Single-agent focus + Foldable split-layout controls when unfolded) */}
      <header className="chat-topbar">
        <div className="chat-topbar-left">
          {isDualPane && onSplitModeChange ? (
            <>
              <button
                type="button"
                className={`chat-nav-btn ${splitMode === 'focus' ? 'active' : ''}`}
                aria-label={splitMode === 'focus' ? '展开左侧主控栏' : '收起左侧专注大屏'}
                title={splitMode === 'focus' ? '展开左侧看板' : '专注大屏模式'}
                onClick={() => onSplitModeChange(splitMode === 'focus' ? 'wide' : 'focus')}
              >
                {splitMode === 'focus' ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
              </button>
              <div className="fold-layout-pill" role="group" aria-label="折叠屏分栏模式">
                <button
                  type="button"
                  className={splitMode === 'wide' ? 'active' : ''}
                  onClick={() => onSplitModeChange('wide')}
                  title="代码宽屏（左40% / 右60%）"
                >
                  宽屏
                </button>
                <button
                  type="button"
                  className={splitMode === 'crease' ? 'active' : ''}
                  onClick={() => onSplitModeChange('crease')}
                  title="对称护折痕（中缝压折痕 50/50）"
                >
                  <Columns2 size={12} />
                  折痕
                </button>
                <button
                  type="button"
                  className={splitMode === 'focus' ? 'active' : ''}
                  onClick={() => onSplitModeChange('focus')}
                  title="单屏全宽专注阅读"
                >
                  <Maximize2 size={11} />
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              className="chat-nav-btn"
              aria-label="打开对话列表侧边栏"
              onClick={() => setDrawerOpen(true)}
            >
              <PanelLeft size={21} />
            </button>
          )}
        </div>

        <div className="chat-center-agent">
          <button
            type="button"
            className="agent-dock-tile"
            aria-label="Antigravity 状态与配额"
            onClick={onOpenSettings}
          >
            <AntiLogo size={27} />
            {unreadTotal > 0 && (
              <span className="unread-badge" style={{ top: -5, right: -5 }}>
                {unreadTotal > 99 ? '99+' : unreadTotal}
              </span>
            )}
            <span className={`state-dot ${wsConnected ? 'running' : ''}`} style={{ animation: isRunning ? undefined : 'none' }} />
            <span className="agent-dock-underline" />
          </button>
        </div>

        <div className="chat-topbar-right">
          {isDualPane && (
            <button
              type="button"
              className="chat-nav-btn"
              aria-label="新建对话"
              title="新建对话"
              onClick={() => onSelectConversation('new')}
            >
              <Plus size={20} />
            </button>
          )}
          <button
            type="button"
            className="chat-nav-btn"
            aria-label="切换电脑工作目录"
            onClick={() => setWorkspaceSheetOpen(true)}
          >
            <Folder size={20} />
          </button>
        </div>
      </header>

      {/* Breadcrumb Path Bar (Exact Screenshot 3: 📁 /path/to/project / 新对话 >) */}
      <div className="chat-breadcrumb">
        <button
          type="button"
          onClick={() => setWorkspaceSheetOpen(true)}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '64%', flexShrink: 1 }}
        >
          <Folder size={14} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
          <span className="breadcrumb-path">{workspacePath || (initialWorkspace === '' ? '独立对话（无绑定目录）' : defaultWorkspace || '选择工作目录')}</span>
        </button>
        <span className="breadcrumb-sep">/</span>
        <span className="breadcrumb-title">{title}</span>
        <ChevronRight size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} />
      </div>

      {/* Main Chat Stream */}
      <div className="chat-messages">
        {loadingDetail && messages.length === 0 ? (
          <div className="chat-empty">
            <Loader2 size={24} className="spin" color="var(--accent)" />
            <div className="chat-empty-text">正在同步对话上下文...</div>
          </div>
        ) : messages.length === 0 ? (
          <div className="chat-empty">
            <MessagesSquare size={40} strokeWidth={1.6} color="var(--text-muted)" />
            <div className="chat-empty-text">已就绪，发送消息开启对话</div>
            <div className="quick-prompts">
              {QUICK_PROMPTS.map((q) => (
                <button key={q} type="button" className="quick-chip" onClick={() => void handleSend(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="msg-row user">
                  <div className="msg-bubble-user">{msg.content}</div>
                </div>
              );
            }

            if (msg.role === 'tool') {
              const isExp = Boolean(expandedTools[msg.id]);
              return (
                <div key={msg.id} className="tool-card">
                  <button
                    type="button"
                    className="tool-header"
                    onClick={() => setExpandedTools((p) => ({ ...p, [msg.id]: !p[msg.id] }))}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      {msg.streaming ? (
                        <Loader2 size={14} className="spin" color="var(--accent)" />
                      ) : (
                        <CheckCircle2 size={14} color="var(--emerald)" />
                      )}
                      <Terminal size={13} color="var(--text-muted)" />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {msg.toolName || 'tool'}
                      </span>
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {typeof msg.durationSeconds === 'number' ? `${msg.durationSeconds.toFixed(1)}s` : msg.streaming ? '执行中' : ''}
                      <ChevronDown size={13} style={{ transform: isExp ? 'rotate(180deg)' : undefined }} />
                    </span>
                  </button>
                  {isExp && (
                    <>
                      {msg.toolParams !== undefined && (
                        <pre className="tool-pre">
                          {typeof msg.toolParams === 'string'
                            ? msg.toolParams
                            : JSON.stringify(msg.toolParams, null, 2)}
                        </pre>
                      )}
                      {msg.toolOutput && <pre className="tool-pre">{msg.toolOutput}</pre>}
                    </>
                  )}
                </div>
              );
            }

            const thinkExp = Boolean(expandedThinking[msg.id]);
            const isThinkingOnly = Boolean(msg.thinking && !msg.content && !msg.streaming);

            if (isThinkingOnly) {
              return (
                <div key={msg.id} className="msg-row">
                  <div className="msg-thinking-only">
                    <div className="thinking-box bare">
                      <button
                        type="button"
                        className="thinking-toggle"
                        onClick={() => setExpandedThinking((p) => ({ ...p, [msg.id]: !p[msg.id] }))}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <Sparkles size={13} />
                          思考过程
                          {msg.usage && (
                            <span style={{ color: 'var(--text-muted)', fontWeight: 500, fontSize: 11 }}>
                              · 输出 {formatTokenCount(msg.usage.outputTokens)}
                            </span>
                          )}
                        </span>
                        <ChevronDown size={14} style={{ transform: thinkExp ? 'rotate(180deg)' : undefined }} />
                      </button>
                      {thinkExp && <div className="thinking-content">{msg.thinking}</div>}
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div key={msg.id} className="msg-row">
                <div className="msg-bubble-assistant">
                  {msg.thinking && (
                    <div className="thinking-box">
                      <button
                        type="button"
                        className="thinking-toggle"
                        onClick={() => setExpandedThinking((p) => ({ ...p, [msg.id]: !p[msg.id] }))}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <Sparkles size={13} />
                          思考过程 {msg.streaming ? '(实时推理中...)' : ''}
                        </span>
                        <ChevronDown size={14} style={{ transform: thinkExp ? 'rotate(180deg)' : undefined }} />
                      </button>
                      {thinkExp && <div className="thinking-content">{msg.thinking}</div>}
                    </div>
                  )}

                  {msg.content ? (
                    <MarkdownView content={msg.content} />
                  ) : msg.streaming ? (
                    <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>Antigravity 正在生成回复...</span>
                  ) : null}

                  {msg.usage && (
                    <div className="msg-meta">
                      <span>{msg.model || activeFamily?.name}</span>
                      <span>输入 {formatTokenCount(msg.usage.inputTokens)}</span>
                      {msg.usage.cacheReadTokens > 0 && (
                        <span style={{ color: 'var(--emerald)' }}>
                          缓存 {formatTokenCount(msg.usage.cacheReadTokens)}
                        </span>
                      )}
                      <span>输出 {formatTokenCount(msg.usage.outputTokens)}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {isRunning && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 6px', fontSize: 12.5, color: 'var(--accent-text)' }}>
            <Loader2 size={14} className="spin" />
            <span>Antigravity 正在电脑端运行任务...</span>
          </div>
        )}

        {errorBanner && <div className="error-banner">{errorBanner}</div>}
        <div ref={scrollEndRef} />
      </div>

      {/* Bottom Input Composer + Model & Effort Pill Bar */}
      <div className="chat-composer-wrap">
        <div className="composer-toolbar">
          <button
            type="button"
            className="toolbar-chip accent"
            onClick={() => setModelSheetOpen(true)}
          >
            <AntiLogo size={14} />
            <span>
              {activeFamily?.name || 'Gemini 4 Neon'} · {effortLabel}
            </span>
            <ChevronDown size={13} />
          </button>

          <button
            type="button"
            className="toolbar-chip"
            onClick={() => setModelSheetOpen(true)}
          >
            <span>{MODE_LABELS[execMode]}</span>
          </button>

          {currentQuota !== null && (
            <button
              type="button"
              className={`quota-pill ${currentQuota <= 20 ? 'low' : ''}`}
              style={{ height: 28, display: 'inline-flex', alignItems: 'center', padding: '0 10px' }}
              onClick={onOpenSettings}
            >
              余量 {currentQuota}%
            </button>
          )}
        </div>

        <div className="composer-box">
          <textarea
            className="composer-textarea"
            rows={1}
            placeholder="给电脑上的 Antigravity 发送指令..."
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
          />

          {isRunning ? (
            <button
              type="button"
              className="send-btn stop"
              aria-label="中止任务"
              onClick={() => void handleAbort()}
            >
              <Square size={14} fill="#fff" />
            </button>
          ) : (
            <button
              type="button"
              className="send-btn"
              aria-label="发送消息"
              disabled={!inputText.trim()}
              onClick={() => void handleSend()}
            >
              <ArrowUp size={19} strokeWidth={2.5} />
            </button>
          )}
        </div>
      </div>

      {/* Screenshot 3 Exact Model & Effort Bottom Sheet */}
      <ModelEffortSheet
        open={modelSheetOpen}
        models={models}
        selectedSlug={selectedSlug}
        mode={execMode}
        onSelect={(slug, effort) => {
          setSelectedSlug(slug);
          setSelectedEffort(effort);
        }}
        onModeChange={setExecMode}
        onClose={() => setModelSheetOpen(false)}
      />

      {/* Workspace Picker Sheet */}
      <WorkspacePickerSheet
        open={workspaceSheetOpen}
        api={api}
        currentPath={workspacePath || defaultWorkspace}
        onSelect={(p) => {
          setWorkspacePath(p);
          if (activeConvId !== 'new') {
            void api.patchConversation(activeConvId, { workspacePath: p }).catch(() => {});
          }
        }}
        onClose={() => setWorkspaceSheetOpen(false)}
      />

      {/* Slide-over Grouped Conversations Drawer (Antigravity Projects + Standalone) */}
      {drawerOpen && (
        <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 17, fontWeight: 800 }}>Antigravity 项目与对话</span>
              <button type="button" onClick={() => setDrawerOpen(false)} style={{ color: 'var(--text-muted)' }}>
                <X size={19} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                className="secondary-btn"
                style={{ height: 38, fontSize: 13 }}
                onClick={() => {
                  setDrawerOpen(false);
                  onBackHome();
                }}
              >
                <Home size={14} /> 概览主页
              </button>
              <button
                type="button"
                className="primary-btn"
                style={{ height: 38, fontSize: 13 }}
                onClick={() => {
                  setDrawerOpen(false);
                  onNewChatInWorkspace(workspacePath || defaultWorkspace);
                }}
              >
                <Plus size={14} /> 新对话
              </button>
            </div>

            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 2 }}>
              <ConversationGroupsView
                conversations={conversations}
                serverProjects={projects}
                usage={usage}
                compact
                selectedConversationId={activeConvId}
                onOpenConversation={(c) => {
                  setDrawerOpen(false);
                  onSelectConversation(c.id);
                }}
                onNewChatInWorkspace={(ws) => {
                  setDrawerOpen(false);
                  onNewChatInWorkspace(ws);
                }}
                onLongPress={onLongPressConversation}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
