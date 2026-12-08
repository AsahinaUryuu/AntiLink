import React, { useEffect, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  CheckCheck,
  Copy,
  FolderInput,
  MailOpen,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  X,
} from 'lucide-react';
import type { ConversationSummary, ProjectGroupSummary } from '../types';
import { AntiLogo } from './AntiLogo';

interface ConversationActionSheetProps {
  item: ConversationSummary | null;
  mode: 'menu' | 'delete';
  projects: ProjectGroupSummary[];
  onClose: () => void;
  onRename: (item: ConversationSummary, newTitle: string) => Promise<void>;
  onTogglePin: (item: ConversationSummary) => Promise<void>;
  onToggleArchive: (item: ConversationSummary) => Promise<void>;
  onToggleUnread: (item: ConversationSummary) => Promise<void>;
  onMoveWorkspace: (item: ConversationSummary, workspacePath: string) => Promise<void>;
  onConfirmDelete: (item: ConversationSummary, purgeLocal: boolean) => Promise<void>;
  onCopied?: (msg: string) => void;
}

export const ConversationActionSheet: React.FC<ConversationActionSheetProps> = ({
  item,
  mode,
  projects,
  onClose,
  onRename,
  onTogglePin,
  onToggleArchive,
  onToggleUnread,
  onMoveWorkspace,
  onConfirmDelete,
  onCopied,
}) => {
  const [view, setView] = useState<'menu' | 'rename' | 'move' | 'delete'>(mode);
  const [titleInput, setTitleInput] = useState('');
  const [purgeLocal, setPurgeLocal] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (item) {
      setView(mode);
      setTitleInput(item.title);
      setPurgeLocal(false);
      setBusy(false);
    }
  }, [item, mode]);

  if (!item) return null;

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = titleInput.trim();
    if (!clean) return;
    await runAction(() => onRename(item, clean));
  };

  return (
    <div className="sheet-backdrop" onClick={() => !busy && onClose()}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />

        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div className="conv-icon-wrap" style={{ width: 38, height: 38, borderRadius: 12 }}>
              <AntiLogo size={22} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 15,
                  fontWeight: 750,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {item.title}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--text-muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {item.projectName ? `项目：${item.projectName}` : '独立对话'} · {item.turnCount} 轮交互
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            style={{ color: 'var(--text-muted)', padding: 4 }}
            aria-label="关闭菜单"
          >
            <X size={18} />
          </button>
        </div>

        {/* View 1: Main Long-Press Action Menu */}
        {view === 'menu' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="sheet-list-card">
              <button
                type="button"
                className="sheet-list-item"
                disabled={busy}
                onClick={() => void runAction(() => onTogglePin(item))}
              >
                <span className="action-row-label">
                  {item.pinned ? <PinOff size={17} color="var(--accent)" /> : <Pin size={17} color="var(--accent)" />}
                  {item.pinned ? '取消置顶' : '置顶对话'}
                </span>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{item.pinned ? '已置顶' : '置顶到顶部'}</span>
              </button>

              <button
                type="button"
                className="sheet-list-item"
                disabled={busy}
                onClick={() => setView('rename')}
              >
                <span className="action-row-label">
                  <Pencil size={17} color="var(--accent)" />
                  重命名对话
                </span>
              </button>

              <button
                type="button"
                className="sheet-list-item"
                disabled={busy}
                onClick={() => setView('move')}
              >
                <span className="action-row-label">
                  <FolderInput size={17} color="var(--accent)" />
                  移动到项目分组
                </span>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{item.projectName || '独立对话'}</span>
              </button>

              <button
                type="button"
                className="sheet-list-item"
                disabled={busy}
                onClick={() => void runAction(() => onToggleUnread(item))}
              >
                <span className="action-row-label">
                  {item.unreadCount > 0 ? <CheckCheck size={17} color="var(--emerald)" /> : <MailOpen size={17} color="var(--accent)" />}
                  {item.unreadCount > 0 ? '标为已读' : '标为未读提醒'}
                </span>
              </button>

              <button
                type="button"
                className="sheet-list-item"
                disabled={busy}
                onClick={() => void runAction(() => onToggleArchive(item))}
              >
                <span className="action-row-label">
                  {item.archived ? <ArchiveRestore size={17} color="var(--emerald)" /> : <Archive size={17} color="var(--warn)" />}
                  {item.archived ? '取消归档（恢复到列表）' : '归档对话'}
                </span>
              </button>

              <button
                type="button"
                className="sheet-list-item"
                disabled={busy}
                onClick={() => {
                  navigator.clipboard?.writeText(item.title).catch(() => {});
                  onCopied?.('已复制对话标题');
                  onClose();
                }}
              >
                <span className="action-row-label">
                  <Copy size={17} color="var(--text-secondary)" />
                  复制对话标题
                </span>
              </button>
            </div>

            <div className="sheet-list-card">
              <button
                type="button"
                className="sheet-list-item"
                disabled={busy}
                style={{ color: 'var(--danger-text)' }}
                onClick={() => setView('delete')}
              >
                <span className="action-row-label">
                  <Trash2 size={17} color="var(--danger)" />
                  删除对话
                </span>
              </button>
            </div>
          </div>
        )}

        {/* View 2: Inline Rename */}
        {view === 'rename' && (
          <form onSubmit={handleRenameSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field-group">
              <label className="field-label">新对话名称</label>
              <input
                className="field-input"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                maxLength={80}
                autoFocus
                required
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button type="button" className="secondary-btn" disabled={busy} onClick={() => setView('menu')}>
                返回
              </button>
              <button type="submit" className="primary-btn" style={{ height: 42 }} disabled={busy || !titleInput.trim()}>
                <Check size={16} /> 保存名称
              </button>
            </div>
          </form>
        )}

        {/* View 3: Move to Project Group or Standalone */}
        {view === 'move' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>选择该对话要归属的项目分组：</div>
            <div className="sheet-list-card" style={{ maxHeight: '42dvh', overflowY: 'auto' }}>
              <button
                type="button"
                className="sheet-list-item"
                disabled={busy}
                onClick={() => void runAction(() => onMoveWorkspace(item, ''))}
              >
                <span className="action-row-label">
                  <MessageSquare size={16} color="var(--accent)" />
                  独立对话（不绑定项目）
                </span>
                {!item.projectName && <Check size={16} color="var(--emerald)" />}
              </button>
              {projects.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  className="sheet-list-item"
                  disabled={busy}
                  onClick={() => void runAction(() => onMoveWorkspace(item, p.workspacePath))}
                >
                  <span className="action-row-label" style={{ minWidth: 0 }}>
                    <FolderInput size={16} color="var(--accent)" />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                  </span>
                  {item.projectKey === p.key && <Check size={16} color="var(--emerald)" />}
                </button>
              ))}
            </div>
            <button type="button" className="secondary-btn" disabled={busy} onClick={() => setView('menu')}>
              返回操作菜单
            </button>
          </div>
        )}

        {/* View 4: Delete Confirmation Prompt */}
        {view === 'delete' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                padding: '13px 14px',
                borderRadius: 16,
                background: 'var(--danger-soft)',
                color: 'var(--danger-text)',
                fontSize: 13.5,
                lineHeight: 1.55,
              }}
            >
              确定要删除对话 <strong>「{item.title}」</strong> 吗？
              <div style={{ fontSize: 12, opacity: 0.88, marginTop: 4 }}>
                删除后将从 AntiLink 列表永久移除且无法撤销（若只是暂时收纳，建议右滑选择「归档」）。
              </div>
            </div>

            {item.source === 'cli' && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12.5,
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  padding: '2px 4px',
                }}
              >
                <input
                  type="checkbox"
                  checked={purgeLocal}
                  onChange={(e) => setPurgeLocal(e.target.checked)}
                />
                <span>同时清理电脑端该条 CLI 对话本地目录</span>
              </label>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button type="button" className="secondary-btn" disabled={busy} onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="danger-btn"
                disabled={busy}
                onClick={() => void runAction(() => onConfirmDelete(item, purgeLocal))}
              >
                <Trash2 size={15} />
                确认删除
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
