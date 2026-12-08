import React, { useState } from 'react';
import { Plus, Sparkles, X } from 'lucide-react';
import type { ConversationSummary } from '../types';
import { AntiLogo, BotMascotSvg } from './AntiLogo';

interface FloatingBotDockProps {
  unreadTotal: number;
  runningCount: number;
  conversations: ConversationSummary[];
  onOpenConversation: (item: ConversationSummary) => void;
  onNewChat: () => void;
}

export const FloatingBotDock: React.FC<FloatingBotDockProps> = ({
  unreadTotal,
  runningCount,
  conversations,
  onOpenConversation,
  onNewChat,
}) => {
  const [expanded, setExpanded] = useState(false);

  const highlights = conversations
    .filter((c) => c.isRunning || c.unreadCount > 0)
    .slice(0, 5);

  const badgeCount = unreadTotal > 0 ? unreadTotal : runningCount;

  return (
    <div className="floating-bot-wrap">
      {expanded && (
        <div className="floating-bot-tray">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 750, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={14} color="var(--accent)" />
              Antigravity 快捷中心
            </span>
            <button type="button" onClick={() => setExpanded(false)} style={{ color: 'var(--text-muted)' }}>
              <X size={16} />
            </button>
          </div>

          {highlights.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {highlights.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setExpanded(false);
                    onOpenConversation(c);
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '8px 10px',
                    borderRadius: 12,
                    background: 'var(--bg-card-subtle)',
                    border: '1px solid var(--border-card)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <AntiLogo size={18} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 650,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {c.title}
                    </div>
                    <div style={{ fontSize: 11, color: c.isRunning ? 'var(--emerald)' : 'var(--text-muted)' }}>
                      {c.isRunning ? '运行中...' : `${c.unreadCount} 条未读回复`}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '6px 2px' }}>
              当前没有待处理的未读或运行中任务。
            </div>
          )}

          <button
            type="button"
            className="primary-btn"
            style={{ height: 38, fontSize: 13, borderRadius: 12 }}
            onClick={() => {
              setExpanded(false);
              onNewChat();
            }}
          >
            <Plus size={15} />
            发起新对话
          </button>
        </div>
      )}

      <button
        type="button"
        className="floating-bot-btn"
        aria-label="Antigravity 悬浮助手"
        onClick={() => setExpanded((v) => !v)}
      >
        {badgeCount > 0 && (
          <span
            className="unread-badge"
            style={{ top: -4, right: -4, minWidth: 20, height: 20, fontSize: 11 }}
          >
            {badgeCount > 99 ? '99+' : badgeCount}
          </span>
        )}
        <BotMascotSvg size={44} />
        <div
          style={{
            marginTop: -4,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '2px 7px',
            borderRadius: 999,
            background: 'var(--bg-card-subtle)',
            border: '1px solid var(--border-card)',
          }}
        >
          <AntiLogo size={13} />
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: runningCount > 0 ? 'var(--online)' : 'var(--accent)',
            }}
          />
        </div>
      </button>
    </div>
  );
};
