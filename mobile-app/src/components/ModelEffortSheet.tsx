import React from 'react';
import { Check, ShieldCheck } from 'lucide-react';
import type { ModelFamily } from '../types';

interface ModelEffortSheetProps {
  open: boolean;
  models: ModelFamily[];
  selectedSlug: string;
  mode: 'auto' | 'accept-edits' | 'plan';
  onSelect: (slug: string, effort: string) => void;
  onModeChange: (mode: 'auto' | 'accept-edits' | 'plan') => void;
  onClose: () => void;
}

export function findFamilyBySlug(models: ModelFamily[], slug: string): {
  family: ModelFamily | undefined;
  effortKey: string;
  effortLabel: string;
} {
  for (const fam of models) {
    const found = fam.efforts.find((e) => e.slug === slug);
    if (found) return { family: fam, effortKey: found.key, effortLabel: found.label };
  }
  const fallback = models[0];
  const firstEffort = fallback?.efforts.find((e) => e.key === fallback.defaultEffort) || fallback?.efforts[0];
  return {
    family: fallback,
    effortKey: firstEffort?.key || 'high',
    effortLabel: firstEffort?.label || '高',
  };
}

export const ModelEffortSheet: React.FC<ModelEffortSheetProps> = ({
  open,
  models,
  selectedSlug,
  mode,
  onSelect,
  onModeChange,
  onClose,
}) => {
  if (!open) return null;

  const { family: activeFamily, effortKey: activeEffortKey } = findFamilyBySlug(models, selectedSlug);
  const otherFamilies = models.filter((m) => m.id !== activeFamily?.id);

  const modes: Array<{ key: 'auto' | 'accept-edits' | 'plan'; label: string; hint: string }> = [
    { key: 'auto', label: '自动执行', hint: '远程免阻塞' },
    { key: 'accept-edits', label: '编辑模式', hint: '标准文件写入' },
    { key: 'plan', label: '规划只读', hint: '只分析不改文件' },
  ];

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />

        {/* Exact Screenshot 3 active model + 4-tier effort segmented pill */}
        {activeFamily && (
          <div style={{ marginBottom: 12 }}>
            <div className="sheet-active-model-title">{activeFamily.name}</div>
            <div className="effort-track" role="radiogroup" aria-label="思考强度">
              {activeFamily.efforts.map((opt) => {
                const isSelected = opt.key === activeEffortKey;
                return (
                  <button
                    key={opt.slug}
                    type="button"
                    className={`effort-seg ${isSelected ? 'active' : ''}`}
                    onClick={() => onSelect(opt.slug, opt.key)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Candidate model list matching Screenshot 3 */}
        <div className="sheet-list-card">
          {otherFamilies.map((fam) => (
            <button
              key={fam.id}
              type="button"
              className="sheet-list-item"
              onClick={() => onSelect(fam.defaultSlug, fam.defaultEffort)}
            >
              <span>{fam.name}</span>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 500 }}>
                {fam.efforts.map((e) => e.label).join(' / ')}
              </span>
            </button>
          ))}
        </div>

        {/* Compact execution permission mode row */}
        <div style={{ marginTop: 14 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              fontWeight: 650,
              color: 'var(--text-secondary)',
              marginBottom: 8,
              paddingLeft: 2,
            }}
          >
            <ShieldCheck size={14} />
            <span>远程执行权限模式</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            {modes.map((m) => {
              const active = mode === m.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => onModeChange(m.key)}
                  style={{
                    padding: '9px 8px',
                    borderRadius: 14,
                    background: active ? 'var(--accent-soft)' : 'var(--bg-sheet-card)',
                    border: active ? '1px solid var(--accent)' : '1px solid var(--border-card)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 2,
                  }}
                >
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: active ? 'var(--accent-text)' : 'var(--text-primary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    {active && <Check size={12} />}
                    {m.label}
                  </span>
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{m.hint}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
