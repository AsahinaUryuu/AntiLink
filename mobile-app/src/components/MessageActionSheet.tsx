import React, { useEffect } from 'react';
import { Copy, CornerDownLeft, Pencil, RotateCcw, Square, X } from 'lucide-react';
import type { ChatMessage } from '../types';

interface MessageActionSheetProps {
  message: ChatMessage | null;
  isLastUser: boolean;
  isRunning: boolean;
  canRollback: boolean;
  onClose: () => void;
  onEditResend: (msg: ChatMessage) => void;
  onAbortAndEdit: (msg: ChatMessage) => void;
  onFillInput: (msg: ChatMessage) => void;
  onCopy: (msg: ChatMessage) => void;
}

export const MessageActionSheet: React.FC<MessageActionSheetProps> = ({
  message,
  isLastUser,
  isRunning,
  canRollback,
  onClose,
  onEditResend,
  onAbortAndEdit,
  onFillInput,
  onCopy,
}) => {
  useEffect(() => {
    if (!message) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [message, onClose]);

  if (!message) return null;

  const snippet = message.content.replace(/\s+/g, ' ').trim();

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />

        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 750, color: 'var(--text-primary)' }}>
              {isLastUser ? '最后一条指令操作' : '历史指令操作'}
            </div>
            <div className="msg-preview-quote">{snippet}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ color: 'var(--text-muted)', padding: 4, flexShrink: 0 }}
            aria-label="关闭指令操作菜单"
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="sheet-list-card">
            {isLastUser && isRunning && (
              <button
                type="button"
                className="sheet-list-item"
                onClick={() => onAbortAndEdit(message)}
              >
                <span className="action-row-label" style={{ minWidth: 0 }}>
                  <Square size={16} color="var(--danger)" fill="var(--danger)" style={{ flexShrink: 0 }} />
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ color: 'var(--danger-text)' }}>中止任务并编辑重发</span>
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-muted)' }}>
                      先终止当前执行，再修改此指令重新运行
                    </span>
                  </span>
                </span>
              </button>
            )}

            {isLastUser && !isRunning && (
              <button
                type="button"
                className="sheet-list-item"
                onClick={() => onEditResend(message)}
              >
                <span className="action-row-label" style={{ minWidth: 0 }}>
                  {canRollback ? (
                    <RotateCcw size={17} color="var(--accent)" style={{ flexShrink: 0 }} />
                  ) : (
                    <Pencil size={17} color="var(--accent)" style={{ flexShrink: 0 }} />
                  )}
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span>编辑并重发最后一条指令</span>
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-muted)' }}>
                      {canRollback
                        ? '修改内容后将撤回上一轮并重新执行'
                        : '修改内容后将发送更正指令重新执行'}
                    </span>
                  </span>
                </span>
              </button>
            )}

            <button
              type="button"
              className="sheet-list-item"
              onClick={() => onFillInput(message)}
            >
              <span className="action-row-label" style={{ minWidth: 0 }}>
                <CornerDownLeft size={17} color="var(--accent)" style={{ flexShrink: 0 }} />
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <span>填入输入框</span>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-muted)' }}>
                    保留当前记录，作为新指令微调后发送
                  </span>
                </span>
              </span>
            </button>

            <button
              type="button"
              className="sheet-list-item"
              onClick={() => onCopy(message)}
            >
              <span className="action-row-label">
                <Copy size={17} color="var(--text-secondary)" />
                <span>复制指令内容</span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
