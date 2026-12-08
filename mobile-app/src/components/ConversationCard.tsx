import React, { useRef, useState } from 'react';
import { Archive, ArchiveRestore, Pin, Trash2 } from 'lucide-react';
import { formatRelativeTime } from '../api/client';
import type { ConversationSummary, UsageSnapshot } from '../types';
import { AntiLogo } from './AntiLogo';

interface ConversationCardProps {
  item: ConversationSummary;
  usage: UsageSnapshot | null;
  selected?: boolean;
  nested?: boolean;
  hideProjectPrefix?: boolean;
  onOpen: (item: ConversationSummary) => void;
  onSwipeDelete?: (item: ConversationSummary) => void;
  onSwipeArchive?: (item: ConversationSummary) => void;
  onLongPress?: (item: ConversationSummary) => void;
  onQuotaClick?: (e: React.MouseEvent) => void;
}

const SWIPE_THRESHOLD = 72;
const SWIPE_MAX = 112;
const LONG_PRESS_MS = 460;

export const ConversationCard: React.FC<ConversationCardProps> = ({
  item,
  usage,
  selected = false,
  nested = false,
  hideProjectPrefix = false,
  onOpen,
  onSwipeDelete,
  onSwipeArchive,
  onLongPress,
  onQuotaClick,
}) => {
  const [offsetX, setOffsetX] = useState(0);
  const [dragging, setDragging] = useState(false);

  const startRef = useRef<{
    x: number;
    y: number;
    pointerId: number;
    locked: 'none' | 'horizontal' | 'vertical';
    swiped: boolean;
    longPressed: boolean;
    vibratedAtThreshold: boolean;
  } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const suppressClickUntilRef = useRef<number>(0);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Only primary mouse button or touch
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    clearLongPressTimer();

    startRef.current = {
      x: e.clientX,
      y: e.clientY,
      pointerId: e.pointerId,
      locked: 'none',
      swiped: false,
      longPressed: false,
      vibratedAtThreshold: false,
    };

    if (onLongPress) {
      longPressTimerRef.current = window.setTimeout(() => {
        if (!startRef.current || startRef.current.locked !== 'none') return;
        startRef.current.longPressed = true;
        suppressClickUntilRef.current = Date.now() + 500;
        try {
          navigator.vibrate?.(18);
        } catch {
          // ignore
        }
        onLongPress(item);
      }, LONG_PRESS_MS);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = startRef.current;
    if (!st || st.pointerId !== e.pointerId || st.longPressed) return;

    const dx = e.clientX - st.x;
    const dy = e.clientY - st.y;

    if (Math.abs(dx) > 9 || Math.abs(dy) > 9) {
      clearLongPressTimer();
    }

    if (st.locked === 'none') {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        st.locked = 'vertical';
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        if ((dx > 0 && !onSwipeArchive) || (dx < 0 && !onSwipeDelete)) {
          st.locked = 'vertical';
          return;
        }
        st.locked = 'horizontal';
        st.swiped = true;
        setDragging(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      } else {
        return;
      }
    }

    if (st.locked === 'horizontal') {
      let clamped = dx;
      if (clamped > SWIPE_MAX) {
        clamped = SWIPE_MAX + (clamped - SWIPE_MAX) * 0.22;
      } else if (clamped < -SWIPE_MAX) {
        clamped = -SWIPE_MAX + (clamped + SWIPE_MAX) * 0.22;
      }
      if (clamped > 0 && !onSwipeArchive) clamped = 0;
      if (clamped < 0 && !onSwipeDelete) clamped = 0;

      const crossed = Math.abs(clamped) >= SWIPE_THRESHOLD;
      if (crossed && !st.vibratedAtThreshold) {
        st.vibratedAtThreshold = true;
        try {
          navigator.vibrate?.(10);
        } catch {
          // ignore
        }
      } else if (!crossed && st.vibratedAtThreshold) {
        st.vibratedAtThreshold = false;
      }
      setOffsetX(clamped);
    }
  };

  const finishGesture = (e: React.PointerEvent<HTMLDivElement>) => {
    clearLongPressTimer();
    const st = startRef.current;
    if (!st || st.pointerId !== e.pointerId) return;

    const finalDx = offsetX;
    const wasHorizontal = st.locked === 'horizontal';
    startRef.current = null;
    setDragging(false);
    setOffsetX(0);

    if (wasHorizontal) {
      suppressClickUntilRef.current = Date.now() + 360;
      if (finalDx >= SWIPE_THRESHOLD && onSwipeArchive) {
        onSwipeArchive(item);
      } else if (finalDx <= -SWIPE_THRESHOLD && onSwipeDelete) {
        onSwipeDelete(item);
      }
    }
  };

  const handleClick = () => {
    if (Date.now() < suppressClickUntilRef.current) return;
    onOpen(item);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    if (!onLongPress) return;
    e.preventDefault();
    onLongPress(item);
  };

  const bucket = item.modelFamily === 'claude' ? usage?.claude : usage?.gemini;
  const remaining = bucket?.fiveHourRemaining ?? bucket?.weeklyRemaining ?? null;
  const isLow = remaining !== null && remaining <= 20;

  const displayTitle =
    hideProjectPrefix ||
    item.title.includes('·') ||
    !item.projectName ||
    item.projectName === 'Antigravity'
      ? item.title
      : `${item.projectName} · ${item.title}`;

  const archiveArmed = offsetX >= SWIPE_THRESHOLD;
  const deleteArmed = offsetX <= -SWIPE_THRESHOLD;
  const showLeftBg = offsetX > 4;
  const showRightBg = offsetX < -4;

  const innerContent = nested ? (
    <button
      type="button"
      className={`nested-conv-row ${selected ? 'selected' : ''}`}
      onClick={handleClick}
    >
      <div className="conv-icon-wrap" style={{ width: 34, height: 34, borderRadius: 10 }}>
        <AntiLogo size={20} />
        {item.unreadCount > 0 && (
          <span className="unread-badge" style={{ top: -4, right: -4, minWidth: 16, height: 16, fontSize: 10 }}>
            {item.unreadCount > 99 ? '99+' : item.unreadCount}
          </span>
        )}
        <span className={`state-dot ${item.isRunning ? 'running' : ''}`} />
      </div>

      <div className="conv-body" style={{ gap: 2 }}>
        <div className="conv-title-row">
          <span className="conv-title" style={{ fontSize: 13.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {item.pinned && <Pin size={11} color="var(--accent)" style={{ flexShrink: 0 }} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displayTitle}</span>
          </span>
          <span className="conv-time">{formatRelativeTime(item.updatedAt)}</span>
        </div>
        <div className="conv-bottom-row">
          <span className="conv-preview" style={{ fontSize: 12 }}>
            {item.isRunning ? '正在执行 Antigravity 任务...' : item.preview}
          </span>
          {remaining !== null && (
            <span
              className={`quota-pill ${isLow ? 'low' : ''}`}
              style={{ fontSize: 10.5, padding: '2px 7px' }}
              onClick={(e) => {
                if (onQuotaClick) {
                  e.stopPropagation();
                  onQuotaClick(e);
                }
              }}
            >
              余量 {remaining}%
            </span>
          )}
        </div>
      </div>
    </button>
  ) : (
    <button
      type="button"
      className={`conv-card ${selected ? 'selected' : ''}`}
      onClick={handleClick}
    >
      <div className="conv-icon-wrap">
        <AntiLogo size={28} />
        {item.unreadCount > 0 && (
          <span className="unread-badge">{item.unreadCount > 99 ? '99+' : item.unreadCount}</span>
        )}
        <span className={`state-dot ${item.isRunning ? 'running' : ''}`} />
      </div>

      <div className="conv-body">
        <div className="conv-title-row">
          <span className="conv-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {item.pinned && <Pin size={12} color="var(--accent)" style={{ flexShrink: 0 }} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displayTitle}</span>
          </span>
          <span className="conv-time">{formatRelativeTime(item.updatedAt)}</span>
        </div>
        <div className="conv-bottom-row">
          <span className="conv-preview">
            {item.isRunning ? '正在执行 Antigravity 任务...' : item.preview}
          </span>
          {remaining !== null && (
            <span
              className={`quota-pill ${isLow ? 'low' : ''}`}
              onClick={(e) => {
                if (onQuotaClick) {
                  e.stopPropagation();
                  onQuotaClick(e);
                }
              }}
            >
              余量 {remaining}%
            </span>
          )}
        </div>
      </div>
    </button>
  );

  return (
    <div
      className={`swipe-row-shell ${nested ? 'nested' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishGesture}
      onPointerCancel={finishGesture}
      onContextMenu={handleContextMenu}
    >
      {/* Right-swipe backdrop: Archive / Unarchive */}
      {showLeftBg && (
        <div className={`swipe-bg swipe-bg-archive ${archiveArmed ? 'armed' : ''}`}>
          {item.archived ? <ArchiveRestore size={17} /> : <Archive size={17} />}
          <span>{archiveArmed ? (item.archived ? '松手恢复' : '松手归档') : item.archived ? '取消归档' : '归档'}</span>
        </div>
      )}

      {/* Left-swipe backdrop: Delete */}
      {showRightBg && (
        <div className={`swipe-bg swipe-bg-delete ${deleteArmed ? 'armed' : ''}`}>
          <span>{deleteArmed ? '松手删除' : '删除'}</span>
          <Trash2 size={17} />
        </div>
      )}

      <div
        className={`swipe-foreground ${dragging ? 'dragging' : ''}`}
        style={{ transform: offsetX !== 0 ? `translate3d(${offsetX}px, 0, 0)` : undefined }}
      >
        {innerContent}
      </div>
    </div>
  );
};
