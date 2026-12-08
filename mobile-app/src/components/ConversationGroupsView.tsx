import React, { useMemo, useState } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Clock,
  Folder,
  FolderOpen,
  MessageSquare,
  Pin,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { formatRelativeTime } from '../api/client';
import type { ConversationSummary, ProjectGroupSummary, UsageSnapshot } from '../types';
import { ConversationCard } from './ConversationCard';

const STORAGE_COLLAPSED = 'antilink.collapsedGroups.v1';

function loadCollapsedMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_COLLAPSED);
    if (raw) return JSON.parse(raw) as Record<string, boolean>;
  } catch {
    // ignore
  }
  return {};
}

function saveCollapsedMap(map: Record<string, boolean>): void {
  try {
    localStorage.setItem(STORAGE_COLLAPSED, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function deriveProjectGroups(
  conversations: ConversationSummary[],
  serverProjects?: ProjectGroupSummary[],
): {
  projects: ProjectGroupSummary[];
  byProjectKey: Map<string, ConversationSummary[]>;
  standalone: ConversationSummary[];
} {
  const byProjectKey = new Map<string, ConversationSummary[]>();
  const standalone: ConversationSummary[] = [];
  const synthesized = new Map<string, ProjectGroupSummary>();

  for (const c of conversations) {
    if (c.archived) continue;
    const hasProject =
      c.isProject !== undefined
        ? c.isProject
        : Boolean(c.workspacePath && c.workspacePath.trim());
    const key = hasProject
      ? c.projectKey || c.workspacePath.trim().replace(/[\\/]+$/, '').toLowerCase()
      : '__standalone__';

    if (!hasProject || key === '__standalone__') {
      standalone.push(c);
      continue;
    }

    const list = byProjectKey.get(key) || [];
    list.push(c);
    byProjectKey.set(key, list);

    const prev = synthesized.get(key);
    if (!prev) {
      synthesized.set(key, {
        key,
        name: c.projectName || c.workspacePath.split(/[\\/]/).filter(Boolean).pop() || '项目',
        workspacePath: c.workspacePath,
        count: 1,
        unreadCount: c.unreadCount,
        runningCount: c.isRunning ? 1 : 0,
        lastUpdatedAt: c.updatedAt,
      });
    } else {
      prev.count += 1;
      prev.unreadCount += c.unreadCount;
      if (c.isRunning) prev.runningCount += 1;
      if (new Date(c.updatedAt).getTime() > new Date(prev.lastUpdatedAt).getTime()) {
        prev.lastUpdatedAt = c.updatedAt;
      }
    }
  }

  // Merge exact custom names from serverProjects onto synthesized counts (always accurate after local archive/delete)
  if (serverProjects) {
    for (const sp of serverProjects) {
      const target = synthesized.get(sp.key);
      if (target && sp.name) target.name = sp.name;
    }
  }

  const projects = Array.from(synthesized.values()).sort((a, b) => {
    if ((a.runningCount > 0) !== (b.runningCount > 0)) return a.runningCount > 0 ? -1 : 1;
    return new Date(b.lastUpdatedAt).getTime() - new Date(a.lastUpdatedAt).getTime();
  });

  return { projects, byProjectKey, standalone };
}

interface ConversationGroupsViewProps {
  conversations: ConversationSummary[];
  serverProjects?: ProjectGroupSummary[];
  usage: UsageSnapshot | null;
  selectedConversationId?: string;
  compact?: boolean;
  searchOpen?: boolean;
  onSearchClose?: () => void;
  onOpenConversation: (item: ConversationSummary) => void;
  onNewChatInWorkspace: (workspacePath?: string) => void;
  onSwipeDelete?: (item: ConversationSummary) => void;
  onSwipeArchive?: (item: ConversationSummary) => void;
  onLongPress?: (item: ConversationSummary) => void;
  onQuotaClick?: (e: React.MouseEvent) => void;
}

export const ConversationGroupsView: React.FC<ConversationGroupsViewProps> = ({
  conversations,
  serverProjects,
  usage,
  selectedConversationId,
  compact = false,
  searchOpen = false,
  onSearchClose,
  onOpenConversation,
  onNewChatInWorkspace,
  onSwipeDelete,
  onSwipeArchive,
  onLongPress,
  onQuotaClick,
}) => {
  const [activeFilter, setActiveFilter] = useState<string>('grouped');
  const [query, setQuery] = useState('');
  const [userCollapsed, setUserCollapsed] = useState<Record<string, boolean>>(loadCollapsedMap);

  const activeConversations = useMemo(
    () => conversations.filter((c) => !c.archived),
    [conversations],
  );
  const archivedConversations = useMemo(
    () => conversations.filter((c) => c.archived),
    [conversations],
  );

  const filterByQuery = (list: ConversationSummary[]) => {
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.projectName.toLowerCase().includes(q) ||
        c.preview.toLowerCase().includes(q) ||
        c.workspacePath.toLowerCase().includes(q),
    );
  };

  const filteredActive = useMemo(() => filterByQuery(activeConversations), [activeConversations, query]);
  const filteredArchived = useMemo(() => filterByQuery(archivedConversations), [archivedConversations, query]);

  const { projects, byProjectKey, standalone } = useMemo(
    () => deriveProjectGroups(filteredActive, query.trim() ? undefined : serverProjects),
    [filteredActive, serverProjects, query],
  );

  const isProjectExpanded = (proj: ProjectGroupSummary, index: number): boolean => {
    if (query.trim()) return true;
    const saved = userCollapsed[proj.key];
    if (saved !== undefined) return !saved;
    const items = byProjectKey.get(proj.key) || [];
    const hasSelected = Boolean(selectedConversationId && items.some((i) => i.id === selectedConversationId));
    if (index < 2 || proj.runningCount > 0 || proj.unreadCount > 0 || hasSelected) return true;
    return false;
  };

  const toggleGroup = (key: string, currentlyExpanded: boolean) => {
    setUserCollapsed((prev) => {
      const next = { ...prev, [key]: currentlyExpanded };
      saveCollapsedMap(next);
      return next;
    });
  };

  const standaloneExpanded =
    query.trim().length > 0 || userCollapsed['__standalone__'] === undefined
      ? true
      : !userCollapsed['__standalone__'];

  const effectiveFilter =
    activeFilter === '__archived__' && archivedConversations.length === 0 ? 'grouped' : activeFilter;

  const focusedProject =
    effectiveFilter !== 'grouped' &&
    effectiveFilter !== 'recent' &&
    effectiveFilter !== '__standalone__' &&
    effectiveFilter !== '__archived__'
      ? projects.find((p) => p.key === effectiveFilter) || null
      : null;

  const renderDrawerRow = (item: ConversationSummary) => {
    const isCur = Boolean(selectedConversationId && item.id === selectedConversationId);
    return (
      <button
        key={item.id}
        type="button"
        className={`drawer-conv-item ${isCur ? 'selected' : ''}`}
        onClick={() => onOpenConversation(item)}
        onContextMenu={(e) => {
          if (!onLongPress) return;
          e.preventDefault();
          onLongPress(item);
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span className="drawer-conv-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {item.pinned && <Pin size={11} color="var(--accent)" style={{ flexShrink: 0 }} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</span>
          </span>
          <span className="conv-time">{formatRelativeTime(item.updatedAt)}</span>
        </div>
        {item.preview && <div className="drawer-conv-preview">{item.preview}</div>}
      </button>
    );
  };

  const renderCard = (item: ConversationSummary, opts: { nested?: boolean; hideProjectPrefix?: boolean } = {}) => (
    <ConversationCard
      key={item.id}
      item={item}
      usage={usage}
      nested={opts.nested}
      hideProjectPrefix={opts.hideProjectPrefix}
      selected={Boolean(selectedConversationId && item.id === selectedConversationId)}
      onOpen={onOpenConversation}
      onSwipeDelete={onSwipeDelete}
      onSwipeArchive={onSwipeArchive}
      onLongPress={onLongPress}
      onQuotaClick={onQuotaClick}
    />
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 10 : 12 }}>
      {/* Inline search bar */}
      {(searchOpen || compact) && (
        <div className="search-bar-inline">
          <Search size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} />
          <input
            type="text"
            placeholder="搜索项目名、对话标题或摘要..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus={searchOpen && !compact}
          />
          {(query || (searchOpen && onSearchClose)) && (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => {
                if (query) {
                  setQuery('');
                } else {
                  onSearchClose?.();
                }
              }}
              style={{ color: 'var(--text-muted)', display: 'inline-flex', padding: 2 }}
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {/* Thumb-friendly Horizontal Filter Chips */}
      <div className="filter-chips-bar" role="tablist" aria-label="对话分组筛选">
        <button
          type="button"
          role="tab"
          aria-selected={effectiveFilter === 'grouped'}
          className={`filter-chip ${effectiveFilter === 'grouped' ? 'active' : ''}`}
          onClick={() => setActiveFilter('grouped')}
        >
          <span>分组</span>
          <span className="chip-count">{filteredActive.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={effectiveFilter === 'recent'}
          className={`filter-chip ${effectiveFilter === 'recent' ? 'active' : ''}`}
          onClick={() => setActiveFilter('recent')}
        >
          <Clock size={12} />
          <span>最近</span>
        </button>

        {projects.map((p) => (
          <button
            key={p.key}
            type="button"
            role="tab"
            aria-selected={effectiveFilter === p.key}
            className={`filter-chip ${effectiveFilter === p.key ? 'active' : ''}`}
            onClick={() => setActiveFilter(effectiveFilter === p.key ? 'grouped' : p.key)}
          >
            <Folder size={12} />
            <span>{p.name}</span>
            <span className="chip-count">{p.count}</span>
          </button>
        ))}

        {standalone.length > 0 && (
          <button
            type="button"
            role="tab"
            aria-selected={effectiveFilter === '__standalone__'}
            className={`filter-chip ${effectiveFilter === '__standalone__' ? 'active' : ''}`}
            onClick={() => setActiveFilter(effectiveFilter === '__standalone__' ? 'grouped' : '__standalone__')}
          >
            <MessageSquare size={12} />
            <span>独立对话</span>
            <span className="chip-count">{standalone.length}</span>
          </button>
        )}

        {archivedConversations.length > 0 && (
          <button
            type="button"
            role="tab"
            aria-selected={effectiveFilter === '__archived__'}
            className={`filter-chip ${effectiveFilter === '__archived__' ? 'active' : ''}`}
            onClick={() => setActiveFilter(effectiveFilter === '__archived__' ? 'grouped' : '__archived__')}
          >
            <Archive size={12} />
            <span>已归档</span>
            <span className="chip-count">{filteredArchived.length}</span>
          </button>
        )}
      </div>

      {/* Archived View */}
      {effectiveFilter === '__archived__' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="focused-group-banner">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 750, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Archive size={15} color="var(--warn)" />
                已归档对话 · {filteredArchived.length}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                右滑或长按可取消归档，左滑可彻底删除
              </div>
            </div>
          </div>

          {filteredArchived.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', fontSize: 13, color: 'var(--text-muted)' }}>
              暂无匹配的归档对话
            </div>
          ) : compact ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {filteredArchived.map(renderDrawerRow)}
            </div>
          ) : (
            <div className="conv-list">
              {filteredArchived.map((item) => renderCard(item))}
            </div>
          )}
        </div>
      ) : filteredActive.length === 0 ? (
        <div
          style={{
            background: 'var(--bg-card)',
            border: '1px solid var(--border-card)',
            borderRadius: 18,
            padding: '26px 16px',
            textAlign: 'center',
            fontSize: 13,
            color: 'var(--text-muted)',
          }}
        >
          {query ? `未找到与「${query}」匹配的对话或项目` : '当前活跃对话为空（归档内容可在上方「已归档」查看）'}
        </div>
      ) : effectiveFilter === 'recent' ? (
        compact ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {filteredActive.map(renderDrawerRow)}
          </div>
        ) : (
          <div className="conv-list">
            {filteredActive.map((item) => renderCard(item))}
          </div>
        )
      ) : effectiveFilter === '__standalone__' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="focused-group-banner">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 750, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <MessageSquare size={15} color="var(--accent)" />
                独立对话（不绑定项目）
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                共 {standalone.length} 条日常问答与临时任务
              </div>
            </div>
            <button
              type="button"
              className="project-new-btn"
              onClick={() => onNewChatInWorkspace('')}
            >
              <Plus size={14} /> 新对话
            </button>
          </div>

          {compact ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {standalone.map(renderDrawerRow)}
            </div>
          ) : (
            <div className="conv-list">
              {standalone.map((item) => renderCard(item, { hideProjectPrefix: true }))}
            </div>
          )}
        </div>
      ) : focusedProject ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="focused-group-banner">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 14.5, fontWeight: 750, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <FolderOpen size={16} color="var(--accent)" />
                {focusedProject.name}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--text-muted)',
                  marginTop: 2,
                  fontFamily: 'var(--font-mono)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {focusedProject.workspacePath}
              </div>
            </div>
            <button
              type="button"
              className="project-new-btn"
              onClick={() => onNewChatInWorkspace(focusedProject.workspacePath)}
            >
              <Plus size={14} /> 新建
            </button>
          </div>

          {compact ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {(byProjectKey.get(focusedProject.key) || []).map(renderDrawerRow)}
            </div>
          ) : (
            <div className="conv-list">
              {(byProjectKey.get(focusedProject.key) || []).map((item) =>
                renderCard(item, { hideProjectPrefix: true }),
              )}
            </div>
          )}
        </div>
      ) : (
        /* Default Grouped View (Projects + Standalone Conversations) */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {projects.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="group-section-heading">
                <span>项目 · {projects.length}</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>左滑删 · 右滑归档 · 长按更多</span>
              </div>

              {projects.map((proj, idx) => {
                const expanded = isProjectExpanded(proj, idx);
                const items = byProjectKey.get(proj.key) || [];
                return (
                  <div key={proj.key} className="project-group-card">
                    <div className="project-group-header">
                      <button
                        type="button"
                        className="project-group-toggle"
                        onClick={() => toggleGroup(proj.key, expanded)}
                      >
                        {expanded ? (
                          <ChevronDown size={15} color="var(--text-muted)" />
                        ) : (
                          <ChevronRight size={15} color="var(--text-muted)" />
                        )}
                        {expanded ? (
                          <FolderOpen size={16} color="var(--accent)" style={{ flexShrink: 0 }} />
                        ) : (
                          <Folder size={16} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                        )}
                        <span className="project-group-name">{proj.name}</span>
                        <span className="project-count-pill">{proj.count}</span>
                        {proj.runningCount > 0 && <span className="status-dot" title="运行中" />}
                        {proj.unreadCount > 0 && (
                          <span className="project-unread-dot">{proj.unreadCount}</span>
                        )}
                      </button>

                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {!expanded && (
                          <span className="conv-time">{formatRelativeTime(proj.lastUpdatedAt)}</span>
                        )}
                        <button
                          type="button"
                          className="project-plus-icon"
                          aria-label={`在 ${proj.name} 新建对话`}
                          title={`在 ${proj.name} 新建对话`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onNewChatInWorkspace(proj.workspacePath);
                          }}
                        >
                          <Plus size={14} strokeWidth={2.4} />
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="project-group-items">
                        {compact
                          ? items.map(renderDrawerRow)
                          : items.map((item) => renderCard(item, { nested: true, hideProjectPrefix: true }))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {standalone.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="group-section-heading">
                <button
                  type="button"
                  onClick={() => toggleGroup('__standalone__', standaloneExpanded)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    color: 'inherit',
                    fontWeight: 'inherit',
                    fontSize: 'inherit',
                  }}
                >
                  {standaloneExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span>独立对话 · {standalone.length}</span>
                </button>
                <button
                  type="button"
                  className="project-plus-icon"
                  aria-label="新建独立对话"
                  title="新建独立对话"
                  onClick={() => onNewChatInWorkspace('')}
                >
                  <Plus size={14} strokeWidth={2.4} />
                </button>
              </div>

              {standaloneExpanded &&
                (compact ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {standalone.map(renderDrawerRow)}
                  </div>
                ) : (
                  <div className="conv-list">
                    {standalone.map((item) => renderCard(item, { hideProjectPrefix: true }))}
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
