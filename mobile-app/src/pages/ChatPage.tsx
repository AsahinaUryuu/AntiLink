import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  FileText,
  Folder,
  Home,
  ImagePlus,
  Layers,
  Loader2,
  Maximize2,
  MessagesSquare,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { formatTokenCount, type ApiClient } from '../api/client';
import type {
  ChatAttachment,
  ChatMessage,
  ConversationSummary,
  ModelFamily,
  ProjectGroupSummary,
  RunEvent,
  UsageSnapshot,
} from '../types';
import { AntiLogo } from '../components/AntiLogo';
import { ConversationGroupsView } from '../components/ConversationGroupsView';
import { FilePreviewModal, type FilePreviewTarget } from '../components/FilePreviewModal';
import { MarkdownView } from '../components/MarkdownView';
import { MessageActionSheet } from '../components/MessageActionSheet';
import { findFamilyBySlug, ModelEffortSheet } from '../components/ModelEffortSheet';
import { WorkspacePickerSheet } from '../components/WorkspacePickerSheet';
import { formatBytes, prepareFileForUpload } from '../utils/imageFast';

export type FoldableSplitMode = 'wide' | 'crease' | 'focus';

interface ChatPageProps {
  api: ApiClient;
  conversationId: string; // 'new' or real ID
  sessionNonce?: number;
  conversations: ConversationSummary[];
  projects?: ProjectGroupSummary[];
  models: ModelFamily[];
  usage: UsageSnapshot | null;
  defaultWorkspace: string;
  initialWorkspace?: string;
  unreadTotal: number;
  subscribeRunEvents: (listener: (evt: RunEvent) => void) => () => void;
  wsConnected: boolean;
  isDualPane?: boolean;
  splitMode?: FoldableSplitMode;
  onSplitModeChange?: (mode: FoldableSplitMode) => void;
  onBackHome: () => void;
  onSelectConversation: (id: string) => void;
  onPromoteConversation?: (id: string) => void;
  onNewChatInWorkspace: (workspacePath?: string) => void;
  onLongPressConversation?: (item: ConversationSummary) => void;
  onOpenSettings: () => void;
  onConversationChanged: () => void;
  onNotify?: (text: string) => void;
  onActiveDraftChange?: (hasActive: boolean) => void;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
}

const STORAGE_DRAFTS = 'antilink.drafts.v1';

function isMobileOrTouchDevice(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  if (typeof window === 'undefined') return false;
  if (window.matchMedia?.('(pointer: coarse)').matches) return true;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}

function getDraftKey(convId: string, workspaceHint?: string): string {
  if (convId === 'new') {
    const ws = (workspaceHint || '').trim().toLowerCase();
    return ws ? `new:${ws}` : 'new';
  }
  return convId;
}

function loadDraftMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_DRAFTS);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, string>;
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore
  }
  return {};
}

function loadSavedDraft(key: string): string {
  return loadDraftMap()[key] || '';
}

function saveDraftValue(key: string, text: string): void {
  try {
    const map = loadDraftMap();
    if (!text) {
      delete map[key];
    } else {
      map[key] = text;
      const keys = Object.keys(map);
      if (keys.length > 40) {
        for (const oldKey of keys.slice(0, keys.length - 40)) {
          delete map[oldKey];
        }
      }
    }
    localStorage.setItem(STORAGE_DRAFTS, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

const USER_MSG_LONG_PRESS_MS = 420;
const USER_MSG_MOVE_CANCEL_PX = 10;

interface PendingAttachment {
  localId: string;
  file: File;
  name: string;
  originalSize: number;
  finalSize: number;
  isImage: boolean;
  compressed: boolean;
  localPreviewUrl?: string;
  status: 'compressing' | 'uploading' | 'ready' | 'error';
  progress: number;
  uploaded?: ChatAttachment;
  error?: string;
}

type ChatRenderBlock =
  | { kind: 'message'; msg: ChatMessage; index: number }
  | { kind: 'tool_group'; id: string; items: Array<{ msg: ChatMessage; index: number }> };

function isIntermediateExecutionStep(msg: ChatMessage): boolean {
  if (msg.role === 'tool') return true;
  if (msg.role === 'assistant' && Boolean(msg.thinking && !msg.content && !msg.streaming)) return true;
  return false;
}

function buildRenderBlocks(messages: ChatMessage[]): ChatRenderBlock[] {
  const blocks: ChatRenderBlock[] = [];
  let i = 0;
  while (i < messages.length) {
    if (isIntermediateExecutionStep(messages[i])) {
      const items: Array<{ msg: ChatMessage; index: number }> = [];
      while (i < messages.length && isIntermediateExecutionStep(messages[i])) {
        items.push({ msg: messages[i], index: i });
        i += 1;
      }
      if (items.length >= 2) {
        blocks.push({ kind: 'tool_group', id: `grp-${items[0].msg.id}`, items });
      } else {
        blocks.push({ kind: 'message', msg: items[0].msg, index: items[0].index });
      }
    } else {
      blocks.push({ kind: 'message', msg: messages[i], index: i });
      i += 1;
    }
  }
  return blocks;
}

interface UserMessageBubbleProps {
  message: ChatMessage;
  api: ApiClient;
  isLastUser: boolean;
  isEditingTarget: boolean;
  onLongPress: () => void;
  onPreviewAttachment: (att: ChatAttachment) => void;
}

const UserMessageBubble: React.FC<UserMessageBubbleProps> = ({
  message,
  api,
  isLastUser,
  isEditingTarget,
  onLongPress,
  onPreviewAttachment,
}) => {
  const [pressing, setPressing] = useState(false);
  const startRef = useRef<{ x: number; y: number; pointerId: number; fired: boolean } | null>(null);
  const pressVisualTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);

  const clearTimers = () => {
    if (pressVisualTimerRef.current !== null) {
      window.clearTimeout(pressVisualTimerRef.current);
      pressVisualTimerRef.current = null;
    }
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    setPressing(false);
  };

  useEffect(() => () => clearTimers(), []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    clearTimers();
    startRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId, fired: false };

    pressVisualTimerRef.current = window.setTimeout(() => {
      if (startRef.current && !startRef.current.fired) {
        setPressing(true);
      }
    }, 90);

    longPressTimerRef.current = window.setTimeout(() => {
      if (!startRef.current) return;
      startRef.current.fired = true;
      setPressing(false);
      try {
        navigator.vibrate?.(18);
      } catch {
        // ignore
      }
      onLongPress();
    }, USER_MSG_LONG_PRESS_MS);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = startRef.current;
    if (!st || st.pointerId !== e.pointerId || st.fired) return;
    if (Math.abs(e.clientX - st.x) > USER_MSG_MOVE_CANCEL_PX || Math.abs(e.clientY - st.y) > USER_MSG_MOVE_CANCEL_PX) {
      startRef.current = null;
      clearTimers();
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (startRef.current && startRef.current.pointerId === e.pointerId) {
      startRef.current = null;
    }
    clearTimers();
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    clearTimers();
    startRef.current = null;
    onLongPress();
  };

  return (
    <div className="msg-row user">
      {isEditingTarget && (
        <span className="msg-edit-badge">
          <Pencil size={10} />
          正在编辑此指令
        </span>
      )}
      <div
        className={`msg-bubble-user ${pressing ? 'pressing' : ''} ${isEditingTarget ? 'editing-target' : ''}`}
        title={isLastUser ? '长按可编辑重发或复制' : '长按可填入输入框或复制'}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onPointerLeave={handlePointerEnd}
        onContextMenu={handleContextMenu}
      >
        {message.attachments && message.attachments.length > 0 && (
          <div
            className="msg-attachments-grid"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {message.attachments.map((att, idx) => {
              const thumbSrc = att.localPreviewUrl || (att.previewUrl ? api.resolveUrl(att.previewUrl) : '');
              if (att.isImage && thumbSrc) {
                return (
                  <button
                    key={`${att.path}-${idx}`}
                    type="button"
                    className="msg-attach-thumb-btn"
                    onClick={() => onPreviewAttachment(att)}
                    aria-label={`预览图片 ${att.name}`}
                  >
                    <img src={thumbSrc} alt={att.name} className="msg-attach-thumb" loading="lazy" />
                  </button>
                );
              }
              return (
                <button
                  key={`${att.path}-${idx}`}
                  type="button"
                  className="msg-attach-file-pill"
                  onClick={() => onPreviewAttachment(att)}
                >
                  <FileText size={13} />
                  <span>{att.name}</span>
                </button>
              );
            })}
          </div>
        )}
        {message.content && <div>{message.content}</div>}
      </div>
    </div>
  );
};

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
  sessionNonce = 0,
  conversations,
  projects,
  models,
  usage,
  defaultWorkspace,
  initialWorkspace,
  unreadTotal,
  subscribeRunEvents,
  wsConnected,
  isDualPane = false,
  splitMode = 'wide',
  onSplitModeChange,
  onBackHome,
  onSelectConversation,
  onPromoteConversation,
  onNewChatInWorkspace,
  onLongPressConversation,
  onOpenSettings,
  onConversationChanged,
  onNotify,
  onActiveDraftChange,
  backHandlerRef,
}) => {
  const isMobileTouch = useMemo(() => isMobileOrTouchDevice(), []);
  const initialDraftKey = getDraftKey(conversationId, initialWorkspace ?? defaultWorkspace);

  const [activeConvId, setActiveConvId] = useState(conversationId);
  const [title, setTitle] = useState('新对话');
  const [workspacePath, setWorkspacePath] = useState(initialWorkspace !== undefined ? initialWorkspace : defaultWorkspace || '');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [selectedSlug, setSelectedSlug] = useState('gemini-4-neon-high');
  const [selectedEffort, setSelectedEffort] = useState('high');
  const [execMode, setExecMode] = useState<'auto' | 'accept-edits' | 'plan'>('auto');

  const [inputText, setInputText] = useState(() => loadSavedDraft(initialDraftKey));
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [aborting, setAborting] = useState(false);
  const [lastRunAborted, setLastRunAborted] = useState(false);
  const [canRollbackLastTurn, setCanRollbackLastTurn] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');

  const [messageSheetTarget, setMessageSheetTarget] = useState<{
    msg: ChatMessage;
    index: number;
    isLastUser: boolean;
  } | null>(null);
  const [editingTarget, setEditingTarget] = useState<{
    msgId: string;
    index: number;
    originalContent: string;
    isFirstUser: boolean;
  } | null>(null);

  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [workspaceSheetOpen, setWorkspaceSheetOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [filePreview, setFilePreview] = useState<FilePreviewTarget | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [sendOriginalImage, setSendOriginalImage] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  const lastSeqRef = useRef<number>(0);
  const activeRunIdRef = useRef<string | null>(null);
  const viewTokenRef = useRef<number>(0);
  const promotedConvIdRef = useRef<string | null>(null);
  const persistedStepsRef = useRef<Set<string>>(new Set());
  const abortPendingRef = useRef<boolean>(false);
  const isNearBottomRef = useRef<boolean>(true);
  const draftKeyRef = useRef<string>(initialDraftKey);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  activeRunIdRef.current = activeRunId;

  const { firstUserIndex, lastUserIndex } = useMemo(() => {
    let first = -1;
    let last = -1;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].role === 'user') {
        if (first === -1) first = i;
        last = i;
      }
    }
    return { firstUserIndex: first, lastUserIndex: last };
  }, [messages]);

  const canRollbackEffective =
    canRollbackLastTurn || activeConvId === 'new' || activeConvId.startsWith('pending-');

  // Auto-resize composer textarea cleanly for multi-line prompt editing
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 156)}px`;
  }, [inputText, isDualPane]);

  // Persist unsent draft per conversation (never clobber normal drafts while in edit-last-turn mode)
  useEffect(() => {
    if (editingTarget) return;
    const key = draftKeyRef.current;
    const timer = window.setTimeout(() => {
      saveDraftValue(key, inputText);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [inputText, editingTarget]);

  const renderBlocks = useMemo(() => buildRenderBlocks(messages), [messages]);
  const hasUploadingAttachments = pendingAttachments.some(
    (a) => a.status === 'compressing' || a.status === 'uploading',
  );
  const readyAttachments = pendingAttachments.filter((a) => a.status === 'ready' && a.uploaded);

  // Inform App shell whether user is actively typing/editing/running so folding inner -> cover keeps Chat visible
  useEffect(() => {
    onActiveDraftChange?.(
      Boolean(inputText.trim() || pendingAttachments.length > 0 || editingTarget || activeRunId || sending),
    );
  }, [inputText, pendingAttachments.length, editingTarget, activeRunId, sending, onActiveDraftChange]);

  // Register Android hardware back button handler for in-chat sheets / drawer / preview / edit mode
  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = () => {
      if (filePreview) {
        setFilePreview(null);
        return true;
      }
      if (messageSheetTarget) {
        setMessageSheetTarget(null);
        return true;
      }
      if (modelSheetOpen) {
        setModelSheetOpen(false);
        return true;
      }
      if (workspaceSheetOpen) {
        setWorkspaceSheetOpen(false);
        return true;
      }
      if (drawerOpen) {
        setDrawerOpen(false);
        return true;
      }
      if (editingTarget) {
        setEditingTarget(null);
        setInputText(loadSavedDraft(draftKeyRef.current));
        return true;
      }
      return false;
    };
    return () => {
      if (backHandlerRef) backHandlerRef.current = null;
    };
  }, [backHandlerRef, filePreview, messageSheetTarget, modelSheetOpen, workspaceSheetOpen, drawerOpen, editingTarget]);

  // Sync prop conversationId / sessionNonce -> state (with seamless promotion from 'new' -> realId)
  useEffect(() => {
    if (promotedConvIdRef.current && promotedConvIdRef.current === conversationId) {
      promotedConvIdRef.current = null;
      const oldDraftKey = draftKeyRef.current;
      const nextDraftKey = getDraftKey(conversationId);
      draftKeyRef.current = nextDraftKey;
      if (oldDraftKey !== nextDraftKey && !editingTarget) {
        saveDraftValue(oldDraftKey, '');
        saveDraftValue(nextDraftKey, inputText);
      }
      return;
    }

    const token = ++viewTokenRef.current;
    const nextWs = initialWorkspace !== undefined ? initialWorkspace : defaultWorkspace || '';
    const nextDraftKey = getDraftKey(conversationId, nextWs);
    draftKeyRef.current = nextDraftKey;

    setActiveConvId(conversationId);
    setErrorBanner('');
    setActiveRunId(null);
    activeRunIdRef.current = null;
    setSending(false);
    setAborting(false);
    setLastRunAborted(false);
    setEditingTarget(null);
    setMessageSheetTarget(null);
    setFilePreview(null);
    setPendingAttachments((prev) => {
      for (const a of prev) {
        if (a.localPreviewUrl) {
          try {
            URL.revokeObjectURL(a.localPreviewUrl);
          } catch {
            // ignore
          }
        }
      }
      return [];
    });
    setCanRollbackLastTurn(conversationId === 'new');
    setInputText(loadSavedDraft(nextDraftKey));
    abortPendingRef.current = false;
    lastSeqRef.current = 0;
    persistedStepsRef.current = new Set();
    isNearBottomRef.current = true;

    if (conversationId === 'new') {
      setTitle('新对话');
      setWorkspacePath(nextWs);
      setMessages([]);
      setLoadingDetail(false);
      return;
    }

    setLoadingDetail(true);
    api
      .getConversation(conversationId)
      .then((detail) => {
        if (viewTokenRef.current !== token) return;
        setTitle(detail.summary.title || '对话');
        setWorkspacePath(detail.summary.workspacePath ?? '');
        if (detail.summary.model) {
          const found = findFamilyBySlug(models, detail.summary.model);
          if (found.family) {
            setSelectedSlug(detail.summary.model);
            setSelectedEffort(found.effortKey);
          }
        }
        setCanRollbackLastTurn(Boolean(detail.canRollbackLastTurn));

        const hydratedMessages = [...detail.messages];
        // Track persisted step indices so replaying activeRunEvents never duplicates already-flushed turns
        const persisted = new Set<string>();
        for (const m of hydratedMessages) {
          if (m.role === 'assistant' || m.role === 'tool') {
            persisted.add(`${m.role}:${m.stepIndex}`);
          }
        }
        persistedStepsRef.current = persisted;

        // If a run is active on this conversation and its prompt hasn't flushed to transcript.jsonl yet, show it cleanly
        if (detail.activeRunId && detail.activeRunPrompt) {
          const lastUser = [...hydratedMessages].reverse().find((m) => m.role === 'user');
          if (!lastUser || lastUser.content.trim() !== detail.activeRunPrompt.trim()) {
            hydratedMessages.push({
              id: `active-prompt-${detail.activeRunId}`,
              stepIndex: hydratedMessages.length,
              role: 'user',
              content: detail.activeRunPrompt,
              attachments: detail.activeRunAttachments,
              createdAt: detail.activeRunStartedAt || new Date().toISOString(),
            });
          }
        }

        setMessages(hydratedMessages);
        if (detail.activeRunId) {
          activeRunIdRef.current = detail.activeRunId;
          setActiveRunId(detail.activeRunId);
          for (const evt of detail.activeRunEvents) {
            applyRunEvent(evt, token);
          }
        }
        void api.patchConversation(conversationId, { markRead: true }).catch(() => {});
      })
      .catch((err) => {
        if (viewTokenRef.current === token) setErrorBanner((err as Error).message);
      })
      .finally(() => {
        if (viewTokenRef.current === token) setLoadingDetail(false);
      });

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, sessionNonce, initialWorkspace]);

  // Apply streaming run events with deduplication via monotonic per-run seq
  const applyRunEvent = (evt: RunEvent, expectedToken?: number) => {
    if (expectedToken !== undefined && viewTokenRef.current !== expectedToken) return;
    if (evt.seq <= lastSeqRef.current) return;
    lastSeqRef.current = evt.seq;

    if (evt.type === 'init') {
      if (evt.conversationId && !evt.conversationId.startsWith('pending-')) {
        setActiveConvId(evt.conversationId);
        if (conversationId === 'new' || conversationId !== evt.conversationId) {
          promotedConvIdRef.current = evt.conversationId;
          onPromoteConversation?.(evt.conversationId);
        }
      }
      if (evt.cwd && initialWorkspace !== '') setWorkspacePath(evt.cwd);
      return;
    }

    if (evt.type === 'text_delta' || evt.type === 'thinking_delta') {
      if (evt.stepIndex !== undefined && persistedStepsRef.current.has(`assistant:${evt.stepIndex}`)) {
        return;
      }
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
      if (evt.stepIndex !== undefined && persistedStepsRef.current.has(`tool:${evt.stepIndex}`)) {
        return;
      }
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
      activeRunIdRef.current = null;
      setActiveRunId(null);
      setSending(false);
      setAborting(false);
      setLastRunAborted(false);
      abortPendingRef.current = false;
      setMessages((prev) => {
        const finalized = prev.map((m) => (m.streaming ? { ...m, streaming: false } : m));
        const hasAssistantText = finalized.some(
          (m) => m.id.startsWith(`stream-${evt.runId}-step-`) && m.content.trim(),
        );
        if (!hasAssistantText && evt.text && evt.text.trim()) {
          const lastMsg = finalized[finalized.length - 1];
          if (!(lastMsg && lastMsg.role === 'assistant' && lastMsg.content.trim() === evt.text.trim())) {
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
        }
        return finalized;
      });
      if (evt.conversationId && !evt.conversationId.startsWith('pending-')) {
        setActiveConvId(evt.conversationId);
        if (evt.conversationId !== conversationId) {
          promotedConvIdRef.current = evt.conversationId;
          onPromoteConversation?.(evt.conversationId);
        }
      }
      onConversationChanged();
      return;
    }

    if (evt.type === 'error') {
      const wasAborted = Boolean(evt.aborted || (evt.error && evt.error.includes('手动中止')));
      activeRunIdRef.current = null;
      setActiveRunId(null);
      setSending(false);
      setAborting(false);
      abortPendingRef.current = false;
      setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      if (evt.conversationId && !evt.conversationId.startsWith('pending-')) {
        setActiveConvId(evt.conversationId);
      }
      if (wasAborted) {
        setLastRunAborted(true);
        setErrorBanner('');
      } else {
        setLastRunAborted(false);
        setErrorBanner(evt.error || '执行出错');
      }
      onConversationChanged();
    }
  };

  const applyRunEventRef = useRef(applyRunEvent);
  applyRunEventRef.current = applyRunEvent;

  // Synchronous Pub/Sub WS run event subscription (never drops frames during multi-project parallel runs!)
  useEffect(() => {
    let gapFetchInFlight = false;
    return subscribeRunEvents((evt) => {
      const curRunId = activeRunIdRef.current;
      if (!curRunId || evt.runId !== curRunId) return;
      const capturedToken = viewTokenRef.current;

      // Detect per-run sequence gap (e.g. momentary reconnect) and fetch exact missing range immediately
      if (lastSeqRef.current > 0 && evt.seq > lastSeqRef.current + 1 && !gapFetchInFlight) {
        gapFetchInFlight = true;
        api
          .getRunEvents(curRunId, lastSeqRef.current)
          .then((res) => {
            if (viewTokenRef.current !== capturedToken || activeRunIdRef.current !== curRunId) return;
            for (const missed of res.events) {
              applyRunEventRef.current(missed, capturedToken);
            }
          })
          .catch(() => {
            if (viewTokenRef.current === capturedToken && activeRunIdRef.current === curRunId) {
              applyRunEventRef.current(evt, capturedToken);
            }
          })
          .finally(() => {
            gapFetchInFlight = false;
          });
        return;
      }

      applyRunEventRef.current(evt, capturedToken);
    });
  }, [subscribeRunEvents, api]);

  // Anti-message-swallowing catch-up whenever WS reconnects or app resumes during an active run
  useEffect(() => {
    if (!activeRunId) return;
    const capturedToken = viewTokenRef.current;
    const capturedRunId = activeRunId;
    const catchUp = () => {
      if (viewTokenRef.current !== capturedToken || activeRunIdRef.current !== capturedRunId) return;
      api
        .getRunEvents(capturedRunId, lastSeqRef.current)
        .then((res) => {
          if (viewTokenRef.current !== capturedToken || activeRunIdRef.current !== capturedRunId) return;
          for (const evt of res.events) applyRunEventRef.current(evt, capturedToken);
        })
        .catch(() => {});
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') catchUp();
    };
    const timer = window.setInterval(catchUp, wsConnected ? 8000 : 2500);
    window.addEventListener('focus', catchUp);
    document.addEventListener('visibilitychange', onVisible);
    if (wsConnected) catchUp();
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', catchUp);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRunId, wsConnected]);

  // Smart auto-scroll: follow new messages and streaming text only if user hasn't scrolled up
  const lastMessageTailLen = messages.length > 0 ? messages[messages.length - 1].content.length + (messages[messages.length - 1].thinking?.length || 0) : 0;
  useEffect(() => {
    if (!isNearBottomRef.current) return;
    scrollEndRef.current?.scrollIntoView({ behavior: activeRunId ? 'auto' : 'smooth', block: 'end' });
  }, [messages.length, lastMessageTailLen, activeRunId]);

  const focusComposerAtEnd = (text: string) => {
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const pos = text.length;
      try {
        el.setSelectionRange(pos, pos);
      } catch {
        // ignore
      }
    });
  };

  const enterEditLastUser = (msg: ChatMessage, index: number) => {
    setMessageSheetTarget(null);
    setEditingTarget({
      msgId: msg.id,
      index,
      originalContent: msg.content,
      isFirstUser: index === firstUserIndex,
    });
    setInputText(msg.content);
    focusComposerAtEnd(msg.content);
  };

  const cancelEditMode = () => {
    setEditingTarget(null);
    setInputText(loadSavedDraft(draftKeyRef.current));
  };

  const uploadOneAttachment = async (localId: string, file: File, useOriginal: boolean) => {
    setPendingAttachments((prev) =>
      prev.map((a) =>
        a.localId === localId ? { ...a, status: 'compressing', progress: 5, error: undefined } : a,
      ),
    );
    try {
      const prepared = await prepareFileForUpload(file, { original: useOriginal });
      setPendingAttachments((prev) =>
        prev.map((a) =>
          a.localId === localId
            ? {
                ...a,
                name: prepared.filename,
                finalSize: prepared.finalSize,
                isImage: prepared.isImage,
                compressed: prepared.compressed,
                localPreviewUrl: prepared.localPreviewUrl || a.localPreviewUrl,
                status: 'uploading',
                progress: 18,
              }
            : a,
        ),
      );
      const uploaded = await api.uploadFileChunked(
        prepared.blob,
        prepared.filename,
        prepared.mimeType,
        (pct) => {
          setPendingAttachments((prev) =>
            prev.map((a) => (a.localId === localId ? { ...a, progress: Math.max(20, pct) } : a)),
          );
        },
      );
      setPendingAttachments((prev) =>
        prev.map((a) =>
          a.localId === localId
            ? {
                ...a,
                status: 'ready',
                progress: 100,
                uploaded: {
                  ...uploaded,
                  localPreviewUrl: prepared.localPreviewUrl,
                },
              }
            : a,
        ),
      );
    } catch (err) {
      setPendingAttachments((prev) =>
        prev.map((a) =>
          a.localId === localId
            ? { ...a, status: 'error', error: (err as Error).message || '上传失败' }
            : a,
        ),
      );
    }
  };

  const handleFilesSelected = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList).slice(0, 6);
    if (incoming.length === 0) return;

    const newItems: PendingAttachment[] = incoming.map((file) => ({
      localId: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      name: file.name || 'image.png',
      originalSize: file.size,
      finalSize: file.size,
      isImage: file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name),
      compressed: false,
      localPreviewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
      status: 'compressing',
      progress: 0,
    }));

    setPendingAttachments((prev) => [...prev, ...newItems].slice(0, 8));
    // Immediately compress & pre-upload in background so hitting Send has 0ms upload wait!
    for (const item of newItems) {
      void uploadOneAttachment(item.localId, item.file, sendOriginalImage);
    }
  };

  const removePendingAttachment = (localId: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((a) => a.localId === localId);
      if (target?.localPreviewUrl) {
        try {
          URL.revokeObjectURL(target.localPreviewUrl);
        } catch {
          // ignore
        }
      }
      return prev.filter((a) => a.localId !== localId);
    });
  };

  const handleCopyAssistantReply = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedMsgId(msg.id);
      onNotify?.('已复制回复全文');
      setTimeout(() => setCopiedMsgId((cur) => (cur === msg.id ? null : cur)), 1800);
    } catch {
      onNotify?.('复制失败，请手动长按选取');
    }
  };

  const handleQuoteAssistantReply = (msg: ChatMessage) => {
    const snippet = msg.content
      .replace(/```[\s\S]*?```/g, '[代码块]')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 3)
      .map((l) => `> ${l.slice(0, 90)}`)
      .join('\n');
    const next = `${snippet}\n\n${inputText}`;
    setInputText(next);
    focusComposerAtEnd(next);
  };

  const handleExportAssistantMarkdown = (msg: ChatMessage) => {
    try {
      const blob = new Blob([msg.content], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `AntiLink-${title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 24) || 'reply'}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify?.('已导出 Markdown 文件');
    } catch {
      onNotify?.('当前环境不支持直接导出，已建议点击「复制全文」');
    }
  };

  const handleSend = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? inputText).trim();
    const attachedNow = promptOverride === undefined ? readyAttachments : [];
    if ((!prompt && attachedNow.length === 0) || sending || activeRunId) return;
    if (promptOverride === undefined && hasUploadingAttachments) {
      onNotify?.('附件正在高速上传中，请稍候 1 秒...');
      return;
    }

    const capturedToken = viewTokenRef.current;
    const capturedDraftKey = draftKeyRef.current;
    const currentEdit = promptOverride === undefined ? editingTarget : null;
    const isEdit = Boolean(currentEdit);
    const shouldSliceOptimistically = isEdit && canRollbackEffective;

    const prevMessages = messages;
    const prevTitle = title;
    const prevAborted = lastRunAborted;
    const prevPendingAttachments = pendingAttachments;

    const attachmentsToSend: ChatAttachment[] = attachedNow
      .map((a) => a.uploaded!)
      .filter(Boolean);
    const effectivePrompt = prompt || '请查看并分析这些附件';

    setErrorBanner('');
    setInputText('');
    if (!isEdit) {
      saveDraftValue(capturedDraftKey, '');
    }
    if (promptOverride === undefined) {
      setPendingAttachments([]);
    }
    setEditingTarget(null);
    setLastRunAborted(false);
    setSending(true);
    setAborting(false);
    abortPendingRef.current = false;
    lastSeqRef.current = 0;
    persistedStepsRef.current = new Set();
    isNearBottomRef.current = true;

    // Optimistic user bubble (replace from last user turn when editing with rollback support)
    const optimisticId = `local-user-${Date.now()}`;
    const nextUserMsg: ChatMessage = {
      id: optimisticId,
      stepIndex: shouldSliceOptimistically && currentEdit ? currentEdit.index : prevMessages.length,
      role: 'user',
      content: effectivePrompt,
      attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => {
      const base = shouldSliceOptimistically && currentEdit ? prev.slice(0, currentEdit.index) : prev;
      return [...base, nextUserMsg];
    });

    if (title === '新对话' || currentEdit?.isFirstUser) {
      setTitle(effectivePrompt.slice(0, 28));
    }

    const effectiveWorkspace =
      initialWorkspace === '' && !workspacePath ? '' : workspacePath || defaultWorkspace;

    try {
      const res = await api.sendMessage(activeConvId, {
        prompt: effectivePrompt,
        model: selectedSlug,
        effort: selectedEffort,
        mode: execMode,
        workspacePath: effectiveWorkspace,
        replaceLastTurn: isEdit || undefined,
        attachments:
          attachmentsToSend.length > 0
            ? attachmentsToSend.map((a) => ({
                name: a.name,
                path: a.path,
                mimeType: a.mimeType,
                size: a.size,
              }))
            : undefined,
      });

      // User switched to another parallel project/conversation while POST was in flight -> do NOT bleed state!
      if (viewTokenRef.current !== capturedToken) {
        onConversationChanged();
        return;
      }

      if (typeof res.canRollbackLastTurn === 'boolean') {
        setCanRollbackLastTurn(res.canRollbackLastTurn);
      }

      if (isEdit && res.rolledBack === false && shouldSliceOptimistically) {
        setMessages([...prevMessages, nextUserMsg]);
      } else if (isEdit && res.rolledBack) {
        onNotify?.('已撤回上一轮并重新执行');
      }

      if (res.conversationId && !res.conversationId.startsWith('pending-')) {
        setActiveConvId(res.conversationId);
      } else if (res.replacedConversationId) {
        setActiveConvId('new');
      }

      if (abortPendingRef.current) {
        abortPendingRef.current = false;
        activeRunIdRef.current = res.runId;
        setActiveRunId(res.runId);
        void executeAbort(res.runId, capturedToken);
        return;
      }

      activeRunIdRef.current = res.runId;
      setActiveRunId(res.runId);
      onConversationChanged();
    } catch (err) {
      if (viewTokenRef.current !== capturedToken) return;
      setSending(false);
      setAborting(false);
      abortPendingRef.current = false;
      setMessages(prevMessages);
      setTitle(prevTitle);
      setLastRunAborted(prevAborted);
      if (promptOverride === undefined) {
        setPendingAttachments(prevPendingAttachments);
      }
      if (currentEdit) {
        setEditingTarget(currentEdit);
      } else {
        saveDraftValue(capturedDraftKey, prompt);
      }
      setInputText(prompt);
      setErrorBanner((err as Error).message);
    }
  };

  const executeAbort = async (runId: string, expectedToken?: number) => {
    const capturedToken = expectedToken ?? viewTokenRef.current;
    setAborting(true);
    try {
      const res = await api.abortRun(runId);
      if (viewTokenRef.current !== capturedToken) {
        onConversationChanged();
        return;
      }
      activeRunIdRef.current = null;
      setActiveRunId(null);
      setSending(false);
      setAborting(false);
      setLastRunAborted(true);
      setErrorBanner('');
      setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      if (res.conversationId && !res.conversationId.startsWith('pending-')) {
        setActiveConvId(res.conversationId);
      }
      onNotify?.('已中止任务，长按最后一条指令可编辑重发');
      onConversationChanged();
    } catch {
      if (viewTokenRef.current !== capturedToken) return;
      activeRunIdRef.current = null;
      setActiveRunId(null);
      setSending(false);
      setAborting(false);
      setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      api
        .getRunEvents(runId, lastSeqRef.current)
        .then((res) => {
          if (viewTokenRef.current !== capturedToken) return;
          for (const evt of res.events) applyRunEventRef.current(evt, capturedToken);
        })
        .catch(() => {});
      onConversationChanged();
    }
  };

  const handleAbort = async () => {
    if (aborting) return;
    if (!activeRunId) {
      if (sending) {
        abortPendingRef.current = true;
        setAborting(true);
      }
      return;
    }
    await executeAbort(activeRunId);
  };

  const handleAbortAndEdit = (msg: ChatMessage, index: number) => {
    enterEditLastUser(msg, index);
    void handleAbort();
  };

  const { family: activeFamily, effortLabel } = findFamilyBySlug(models, selectedSlug);
  const currentBucket = activeFamily?.provider === 'claude' ? usage?.claude : usage?.gemini;
  const currentQuota = currentBucket?.fiveHourRemaining ?? currentBucket?.weeklyRemaining ?? null;

  const isRunning = Boolean(activeRunId || sending);

  return (
    <div className="chat-page">
      {/* Top Bar (Split-layout controls when unfolded on foldables/tablets) */}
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
      <div
        ref={messagesContainerRef}
        className="chat-messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
        }}
      >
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
          renderBlocks.map((block) => {
            if (block.kind === 'tool_group') {
              const isGroupSuperseded = Boolean(
                editingTarget &&
                  canRollbackEffective &&
                  block.items.every((it) => it.index > editingTarget.index),
              );
              const groupExpanded = Boolean(expandedGroups[block.id]);
              const toolItems = block.items.filter((it) => it.msg.role === 'tool');
              const activeTool = [...toolItems].reverse().find((it) => it.msg.streaming);
              const totalDur = toolItems.reduce((acc, it) => acc + (it.msg.durationSeconds || 0), 0);
              const toolCounts = new Map<string, number>();
              for (const it of toolItems) {
                const tn = it.msg.toolName || 'tool';
                toolCounts.set(tn, (toolCounts.get(tn) || 0) + 1);
              }
              const summaryParts = Array.from(toolCounts.entries())
                .slice(0, 3)
                .map(([name, cnt]) => (cnt > 1 ? `${name} ×${cnt}` : name));
              const stepCount = toolItems.length > 0 ? toolItems.length : block.items.length;

              return (
                <div
                  key={block.id}
                  className={`tool-group-card ${isGroupSuperseded ? 'msg-superseded' : ''}`}
                >
                  <button
                    type="button"
                    className="tool-group-header"
                    onClick={() => setExpandedGroups((p) => ({ ...p, [block.id]: !p[block.id] }))}
                  >
                    <div className="tool-group-title-row">
                      {activeTool ? (
                        <Loader2 size={14} className="spin" color="var(--accent)" style={{ flexShrink: 0 }} />
                      ) : (
                        <CheckCircle2 size={14} color="var(--emerald)" style={{ flexShrink: 0 }} />
                      )}
                      <Layers size={13} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                      <span className="tool-group-label">
                        {activeTool
                          ? `执行中 · 第 ${stepCount} 步 · ${activeTool.msg.toolName || 'tool'}`
                          : `已执行 ${stepCount} 项操作`}
                      </span>
                    </div>
                    <span className="tool-group-meta">
                      {totalDur > 0 ? `${totalDur.toFixed(1)}s` : activeTool ? '运行中' : ''}
                      <ChevronDown size={14} style={{ transform: groupExpanded ? 'rotate(180deg)' : undefined }} />
                    </span>
                  </button>

                  {!groupExpanded && summaryParts.length > 0 && (
                    <div className="tool-group-chips" onClick={() => setExpandedGroups((p) => ({ ...p, [block.id]: true }))}>
                      {summaryParts.map((part) => (
                        <span key={part} className="tool-mini-chip">
                          {part}
                        </span>
                      ))}
                      {toolCounts.size > 3 && (
                        <span className="tool-mini-chip">+{toolCounts.size - 3}</span>
                      )}
                    </div>
                  )}

                  {groupExpanded && (
                    <div className="tool-group-body">
                      {block.items.map(({ msg: item }) => {
                        if (item.role === 'tool') {
                          const isExp = Boolean(expandedTools[item.id]);
                          return (
                            <div key={item.id} className="tool-card nested">
                              <button
                                type="button"
                                className="tool-header"
                                onClick={() => setExpandedTools((p) => ({ ...p, [item.id]: !p[item.id] }))}
                              >
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                                  {item.streaming ? (
                                    <Loader2 size={13} className="spin" color="var(--accent)" />
                                  ) : (
                                    <CheckCircle2 size={13} color="var(--emerald)" />
                                  )}
                                  <Terminal size={12} color="var(--text-muted)" />
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {item.toolName || 'tool'}
                                  </span>
                                </span>
                                <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                  {typeof item.durationSeconds === 'number'
                                    ? `${item.durationSeconds.toFixed(1)}s`
                                    : item.streaming
                                      ? '执行中'
                                      : ''}
                                  <ChevronDown size={12} style={{ transform: isExp ? 'rotate(180deg)' : undefined }} />
                                </span>
                              </button>
                              {isExp && (
                                <>
                                  {item.toolParams !== undefined && (
                                    <pre className="tool-pre">
                                      {typeof item.toolParams === 'string'
                                        ? item.toolParams
                                        : JSON.stringify(item.toolParams, null, 2)}
                                    </pre>
                                  )}
                                  {item.toolOutput && <pre className="tool-pre">{item.toolOutput}</pre>}
                                </>
                              )}
                            </div>
                          );
                        }
                        const tExp = Boolean(expandedThinking[item.id]);
                        return (
                          <div key={item.id} className="tool-card nested">
                            <button
                              type="button"
                              className="thinking-toggle"
                              onClick={() => setExpandedThinking((p) => ({ ...p, [item.id]: !p[item.id] }))}
                            >
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <Sparkles size={12} />
                                思考过程
                              </span>
                              <ChevronDown size={13} style={{ transform: tExp ? 'rotate(180deg)' : undefined }} />
                            </button>
                            {tExp && <div className="thinking-content">{item.thinking}</div>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            }

            const { msg, index: idx } = block;
            const isSuperseded = Boolean(
              editingTarget && canRollbackEffective && idx > editingTarget.index,
            );

            if (msg.role === 'user') {
              const isLastUser = idx === lastUserIndex;
              const isEditingTarget = editingTarget?.msgId === msg.id;
              return (
                <UserMessageBubble
                  key={msg.id}
                  message={msg}
                  api={api}
                  isLastUser={isLastUser}
                  isEditingTarget={isEditingTarget}
                  onLongPress={() => setMessageSheetTarget({ msg, index: idx, isLastUser })}
                  onPreviewAttachment={(att) => setFilePreview({ attachment: att, workspacePath })}
                />
              );
            }

            if (msg.role === 'tool') {
              const isExp = Boolean(expandedTools[msg.id]);
              return (
                <div key={msg.id} className={`tool-card ${isSuperseded ? 'msg-superseded' : ''}`}>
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
                <div key={msg.id} className={`msg-row ${isSuperseded ? 'msg-superseded' : ''}`}>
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
              <div key={msg.id} className={`msg-row ${isSuperseded ? 'msg-superseded' : ''}`}>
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
                    <MarkdownView
                      content={msg.content}
                      onFileClick={(rawPath, label) =>
                        setFilePreview({ rawPath, label, workspacePath: workspacePath || defaultWorkspace })
                      }
                    />
                  ) : msg.streaming ? (
                    <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>Antigravity 正在生成回复...</span>
                  ) : null}

                  {(!msg.streaming && msg.content) && (
                    <div className="msg-actions-bar">
                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={() => void handleCopyAssistantReply(msg)}
                      >
                        {copiedMsgId === msg.id ? (
                          <Check size={12} color="var(--emerald)" />
                        ) : (
                          <Copy size={12} />
                        )}
                        {copiedMsgId === msg.id ? '已复制' : '复制全文'}
                      </button>
                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={() => handleQuoteAssistantReply(msg)}
                      >
                        <Quote size={12} />
                        引用追问
                      </button>
                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={() => handleExportAssistantMarkdown(msg)}
                      >
                        <Download size={12} />
                        导出 .md
                      </button>
                    </div>
                  )}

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
            <span>{aborting ? '正在中止电脑端任务...' : 'Antigravity 正在电脑端运行任务...'}</span>
          </div>
        )}

        {lastRunAborted && !isRunning && !editingTarget && lastUserIndex !== -1 && (
          <div className="aborted-banner" role="status">
            <span className="aborted-banner-text">
              <RotateCcw size={14} style={{ flexShrink: 0 }} />
              <span>任务已中止 · 长按最后一条指令可编辑重发</span>
            </span>
            <button
              type="button"
              className="aborted-edit-btn"
              onClick={() => enterEditLastUser(messages[lastUserIndex], lastUserIndex)}
            >
              <Pencil size={12} />
              编辑重发
            </button>
          </div>
        )}

        {errorBanner && <div className="error-banner">{errorBanner}</div>}
        <div ref={scrollEndRef} />
      </div>

      {/* Bottom Input Composer + Model & Effort Pill Bar */}
      <div className="chat-composer-wrap">
        {editingTarget && (
          <div className="composer-edit-banner">
            <div className="composer-edit-banner-info">
              <Pencil size={13} color="var(--accent-text)" style={{ flexShrink: 0 }} />
              <span className="composer-edit-banner-title">编辑最后一条指令</span>
              <span className="composer-edit-banner-sub">
                {canRollbackEffective ? '发送后将撤回上一轮' : '发送后将更正上一轮'}
              </span>
            </div>
            <button type="button" className="composer-edit-cancel" onClick={cancelEditMode}>
              <X size={13} />
              取消
            </button>
          </div>
        )}

        {pendingAttachments.length > 0 && (
          <div className="attach-tray">
            {pendingAttachments.map((att) => (
              <div key={att.localId} className={`attach-chip ${att.status}`}>
                {att.isImage && att.localPreviewUrl ? (
                  <img
                    src={att.localPreviewUrl}
                    alt={att.name}
                    className="attach-thumb"
                    onClick={() =>
                      att.uploaded && setFilePreview({ attachment: att.uploaded, workspacePath })
                    }
                  />
                ) : (
                  <div className="attach-thumb file-icon">
                    <FileText size={16} color="var(--accent)" />
                  </div>
                )}
                <div className="attach-chip-info">
                  <div className="attach-chip-name">{att.name}</div>
                  <div className="attach-chip-sub">
                    {att.status === 'compressing' && '极速压缩中...'}
                    {att.status === 'uploading' && `上传中 ${att.progress}%`}
                    {att.status === 'ready' && (
                      <span style={{ color: 'var(--emerald)' }}>
                        {att.compressed
                          ? `${formatBytes(att.originalSize)}→${formatBytes(att.finalSize)}`
                          : formatBytes(att.finalSize)}
                      </span>
                    )}
                    {att.status === 'error' && (
                      <button
                        type="button"
                        style={{ color: 'var(--danger-text)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3 }}
                        onClick={() => void uploadOneAttachment(att.localId, att.file, sendOriginalImage)}
                      >
                        <RefreshCw size={10} /> 重试
                      </button>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="attach-remove-btn"
                  aria-label="移除附件"
                  onClick={() => removePendingAttachment(att.localId)}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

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

          <button
            type="button"
            className={`toolbar-chip ${sendOriginalImage ? '' : 'accent'}`}
            onClick={() => {
              setSendOriginalImage((v) => !v);
              onNotify?.(
                sendOriginalImage ? '已切换：图片极速 WebP 压缩传输' : '已切换：图片无损原图传输',
              );
            }}
            title="切换图片压缩模式"
          >
            <span>{sendOriginalImage ? '原图' : '极速传图'}</span>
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

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.pdf,.txt,.md,.json,.csv,.zip,.log,.py,.ts,.tsx,.js"
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              handleFilesSelected(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <div className={`composer-box ${editingTarget ? 'editing' : ''}`}>
          <button
            type="button"
            className="composer-attach-btn"
            aria-label="上传图片或文件"
            title="上传图片或文件（支持极速压缩）"
            disabled={isRunning}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus size={19} />
          </button>

          <textarea
            ref={textareaRef}
            className="composer-textarea"
            rows={1}
            enterKeyHint={isMobileTouch ? 'enter' : 'send'}
            placeholder={
              editingTarget ? '修改最后一条指令，点击右侧按钮重发...' : '给电脑上的 Antigravity 发送指令...'
            }
            value={inputText}
            onFocus={() => onActiveDraftChange?.(true)}
            onPaste={(e) => {
              const items = e.clipboardData?.files;
              if (items && items.length > 0) {
                e.preventDefault();
                handleFilesSelected(items);
              }
            }}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && editingTarget) {
                e.preventDefault();
                cancelEditMode();
                return;
              }
              // Never hijack Chinese/Japanese IME candidate confirmation
              if (e.nativeEvent.isComposing || e.keyCode === 229) {
                return;
              }
              // Ctrl+Enter / Cmd+Enter sends cleanly on both desktop and mobile hardware keyboards
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void handleSend();
                return;
              }
              // On mobile / touch devices, virtual keyboard Return/Enter MUST insert a newline (use Send button to submit)
              if (isMobileTouch) {
                return;
              }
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
              disabled={aborting}
              onClick={() => void handleAbort()}
            >
              {aborting ? <Loader2 size={15} className="spin" /> : <Square size={14} fill="#fff" />}
            </button>
          ) : (
            <button
              type="button"
              className={`send-btn ${editingTarget ? 'edit-send' : ''}`}
              aria-label={editingTarget ? '保存并重发指令' : '发送消息'}
              disabled={(!inputText.trim() && readyAttachments.length === 0) || hasUploadingAttachments}
              onClick={() => void handleSend()}
            >
              {hasUploadingAttachments ? (
                <Loader2 size={16} className="spin" />
              ) : editingTarget ? (
                <Check size={18} strokeWidth={2.6} />
              ) : (
                <ArrowUp size={19} strokeWidth={2.5} />
              )}
            </button>
          )}
        </div>
      </div>

      {/* File / Image Preview & Download Modal */}
      <FilePreviewModal
        target={filePreview}
        api={api}
        onClose={() => setFilePreview(null)}
        onNotify={onNotify}
      />

      {/* Long-Press User Instruction Action Sheet */}
      <MessageActionSheet
        message={messageSheetTarget?.msg || null}
        isLastUser={Boolean(messageSheetTarget?.isLastUser)}
        isRunning={isRunning}
        canRollback={canRollbackEffective}
        onClose={() => setMessageSheetTarget(null)}
        onEditResend={(msg) => {
          if (messageSheetTarget) {
            enterEditLastUser(msg, messageSheetTarget.index);
          }
        }}
        onAbortAndEdit={(msg) => {
          if (messageSheetTarget) {
            handleAbortAndEdit(msg, messageSheetTarget.index);
          }
        }}
        onFillInput={(msg) => {
          setMessageSheetTarget(null);
          setEditingTarget(null);
          setInputText(msg.content);
          focusComposerAtEnd(msg.content);
        }}
        onCopy={(msg) => {
          navigator.clipboard?.writeText(msg.content).catch(() => {});
          setMessageSheetTarget(null);
          onNotify?.('已复制指令内容');
        }}
      />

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
