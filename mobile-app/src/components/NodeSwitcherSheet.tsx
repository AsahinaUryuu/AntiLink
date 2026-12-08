import React, { useState } from 'react';
import { Check, Globe, Laptop, Plus, Trash2, Wifi } from 'lucide-react';
import type { ServerNodeProfile } from '../types';

interface NodeSwitcherSheetProps {
  open: boolean;
  nodes: ServerNodeProfile[];
  activeNodeId: string;
  onSelectNode: (id: string) => void;
  onSaveNodes: (nodes: ServerNodeProfile[]) => void;
  onClose: () => void;
}

export const NodeSwitcherSheet: React.FC<NodeSwitcherSheetProps> = ({
  open,
  nodes,
  activeNodeId,
  onSelectNode,
  onSaveNodes,
  onClose,
}) => {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://');
  const [kind, setKind] = useState<'vps' | 'lan'>('vps');

  if (!open) return null;

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanUrl = baseUrl.trim().replace(/\/+$/, '');
    if (!cleanName || !cleanUrl) return;
    const next: ServerNodeProfile = {
      id: `node-${Date.now()}`,
      name: cleanName,
      baseUrl: cleanUrl,
      kind,
    };
    const updated = [...nodes, next];
    onSaveNodes(updated);
    onSelectNode(next.id);
    setAdding(false);
    setName('');
    setBaseUrl('https://');
    onClose();
  };

  const handleDelete = (id: string) => {
    if (nodes.length <= 1) return;
    const updated = nodes.filter((n) => n.id !== id);
    onSaveNodes(updated);
    if (activeNodeId === id) {
      onSelectNode(updated[0].id);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <span style={{ fontSize: 16, fontWeight: 750 }}>切换远程节点 / 电脑</span>
          <button
            type="button"
            onClick={() => setAdding((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 12.5,
              fontWeight: 700,
              color: 'var(--accent-text)',
            }}
          >
            <Plus size={15} />
            {adding ? '取消' : '添加节点'}
          </button>
        </div>

        {adding && (
          <form
            onSubmit={handleAdd}
            style={{
              background: 'var(--bg-sheet-card)',
              border: '1px solid var(--border-card)',
              borderRadius: 16,
              padding: 14,
              marginBottom: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                className="secondary-btn"
                style={{
                  height: 36,
                  borderColor: kind === 'vps' ? 'var(--accent)' : undefined,
                  color: kind === 'vps' ? 'var(--accent-text)' : undefined,
                }}
                onClick={() => {
                  setKind('vps');
                  if (!baseUrl || baseUrl.startsWith('http://')) setBaseUrl('https://');
                }}
              >
                <Globe size={14} /> VPS 固定域名
              </button>
              <button
                type="button"
                className="secondary-btn"
                style={{
                  height: 36,
                  borderColor: kind === 'lan' ? 'var(--accent)' : undefined,
                  color: kind === 'lan' ? 'var(--accent-text)' : undefined,
                }}
                onClick={() => {
                  setKind('lan');
                  if (!baseUrl || baseUrl === 'https://') setBaseUrl('http://192.168.1.100:18789');
                }}
              >
                <Wifi size={14} /> 家里局域网
              </button>
            </div>
            <input
              className="field-input"
              placeholder="节点名称，例如：我的台式机 (VPS)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
            <input
              className="field-input"
              placeholder={kind === 'vps' ? 'https://anti.your-domain.com' : 'http://192.168.x.x:18789'}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              required
            />
            <button type="submit" className="primary-btn" style={{ height: 40, fontSize: 13.5 }}>
              保存并切换
            </button>
          </form>
        )}

        <div className="sheet-list-card">
          {nodes.map((node) => {
            const active = node.id === activeNodeId;
            return (
              <div
                key={node.id}
                className="sheet-list-item"
                style={{ cursor: 'pointer' }}
                onClick={() => {
                  onSelectNode(node.id);
                  onClose();
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  {node.kind === 'vps' ? (
                    <Globe size={17} color="var(--accent)" />
                  ) : node.kind === 'lan' ? (
                    <Wifi size={17} color="var(--emerald)" />
                  ) : (
                    <Laptop size={17} color="var(--accent)" />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14.5, fontWeight: 700 }}>{node.name}</div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {node.baseUrl || '当前同源本机服务'}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {active && <Check size={17} color="var(--emerald)" />}
                  {nodes.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(node.id);
                      }}
                      style={{ color: 'var(--text-muted)', padding: 4 }}
                      aria-label="删除节点"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
