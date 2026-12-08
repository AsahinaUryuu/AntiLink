import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, Folder, HardDrive, Loader2 } from 'lucide-react';
import type { ApiClient } from '../api/client';
import type { WorkspaceBrowseResponse } from '../types';

interface WorkspacePickerSheetProps {
  open: boolean;
  api: ApiClient;
  currentPath: string;
  onSelect: (workspacePath: string) => void;
  onClose: () => void;
}

export const WorkspacePickerSheet: React.FC<WorkspacePickerSheetProps> = ({
  open,
  api,
  currentPath,
  onSelect,
  onClose,
}) => {
  const [data, setData] = useState<WorkspaceBrowseResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadDir = async (dir?: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.browseWorkspaces(dir);
      setData(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadDir(currentPath || undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ fontSize: 16, fontWeight: 750 }}>选择电脑工作目录</div>
          {data?.currentDir && (
            <button
              type="button"
              onClick={() => {
                onSelect(data.currentDir);
                onClose();
              }}
              style={{
                padding: '6px 12px',
                borderRadius: 999,
                background: 'var(--accent-grad)',
                color: '#fff',
                fontSize: 12.5,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Check size={14} />
              使用当前目录
            </button>
          )}
        </div>

        {/* Recent workspaces */}
        {data?.recent && data.recent.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 6 }}>最近项目目录</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {data.recent.slice(0, 6).map((p) => {
                const short = p.split(/[\\/]/).filter(Boolean).pop() || p;
                const active = p.toLowerCase() === currentPath.toLowerCase();
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      onSelect(p);
                      onClose();
                    }}
                    className={`toolbar-chip ${active ? 'accent' : ''}`}
                    title={p}
                  >
                    <Folder size={12} />
                    {short}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Current directory navigation bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '9px 11px',
            borderRadius: 12,
            background: 'var(--bg-sheet-card)',
            border: '1px solid var(--border-card)',
            marginBottom: 10,
          }}
        >
          <button
            type="button"
            disabled={!data?.parentDir}
            onClick={() => data?.parentDir && void loadDir(data.parentDir)}
            style={{ opacity: data?.parentDir ? 1 : 0.35, display: 'inline-flex' }}
          >
            <ArrowLeft size={16} />
          </button>
          <span
            style={{
              flex: 1,
              fontSize: 12.5,
              fontFamily: 'var(--font-mono)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {data?.currentDir || '所有本地磁盘'}
          </span>
          <button
            type="button"
            onClick={() => void loadDir('__ROOTS__')}
            style={{ fontSize: 11.5, color: 'var(--accent-text)', fontWeight: 650 }}
          >
            磁盘
          </button>
        </div>

        {error && <div className="error-banner" style={{ marginBottom: 10 }}>{error}</div>}

        {loading ? (
          <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)' }}>
            <Loader2 size={20} className="spin" />
          </div>
        ) : (
          <div className="sheet-list-card" style={{ maxHeight: '42dvh', overflowY: 'auto' }}>
            {data?.folders.length === 0 && (
              <div style={{ padding: 18, textAlign: 'center', fontSize: 13, color: 'var(--text-muted)' }}>
                此目录下没有子文件夹
              </div>
            )}
            {data?.folders.map((folder) => (
              <button
                key={folder.path}
                type="button"
                className="sheet-list-item"
                style={{ padding: '12px 14px', fontSize: 14 }}
                onClick={() => void loadDir(folder.path)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                  {/^[A-Z]:\\$/i.test(folder.name) ? (
                    <HardDrive size={16} color="var(--accent)" />
                  ) : (
                    <Folder size={16} color="var(--accent)" />
                  )}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {folder.name}
                  </span>
                </span>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>进入</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
