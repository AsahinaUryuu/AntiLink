import React, { useState } from 'react';
import { formatTokenCount } from '../api/client';
import type { HeatmapCell, TelemetryStats } from '../types';

interface HeatmapCardProps {
  telemetry: TelemetryStats | null;
  loading?: boolean;
}

export const HeatmapCard: React.FC<HeatmapCardProps> = ({ telemetry, loading }) => {
  const [selectedCell, setSelectedCell] = useState<HeatmapCell | null>(null);

  const cells: HeatmapCell[] =
    telemetry?.heatmap && telemetry.heatmap.length === 147
      ? telemetry.heatmap
      : Array.from({ length: 147 }, (_, idx) => ({
          date: '',
          weekday: idx % 7,
          tokens: 0,
          turns: 0,
          level: 0 as const,
        }));

  return (
    <section className="telemetry-card" aria-label="Antigravity 用量热力图与统计">
      <div className="heatmap-grid" role="grid">
        {cells.map((cell, idx) => {
          const isSel = selectedCell?.date && selectedCell.date === cell.date;
          return (
            <button
              key={cell.date || idx}
              type="button"
              className={`heatmap-cell lv-${cell.level} ${isSel ? 'selected' : ''}`}
              title={cell.date ? `${cell.date}: ${formatTokenCount(cell.tokens)} tokens` : ''}
              onClick={() => {
                if (!cell.date) return;
                setSelectedCell((prev) => (prev?.date === cell.date ? null : cell));
              }}
            />
          );
        })}
      </div>

      {selectedCell && (
        <div className="heatmap-tooltip">
          <span>
            <strong>{selectedCell.date}</strong> · {selectedCell.turns} 轮交互
          </span>
          <strong>{formatTokenCount(selectedCell.tokens)} Tokens</strong>
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-box">
          <span className="kpi-label">今日消耗</span>
          <span className="kpi-value emerald">
            {loading && !telemetry ? '--' : formatTokenCount(telemetry?.todayTokens || 0)}
          </span>
        </div>
        <div className="kpi-box">
          <span className="kpi-label">累计消耗</span>
          <span className="kpi-value">
            {loading && !telemetry ? '--' : formatTokenCount(telemetry?.totalTokens || 0)}
          </span>
        </div>
        <div className="kpi-box">
          <span className="kpi-label">缓存命中</span>
          <span className="kpi-value">
            {loading && !telemetry ? '--' : `${(telemetry?.cacheHitRate ?? 0).toFixed(1)}%`}
          </span>
        </div>
        <div className="kpi-box">
          <span className="kpi-label">对话轮次</span>
          <span className="kpi-value">
            {loading && !telemetry ? '--' : String(telemetry?.totalTurns ?? 0)}
          </span>
        </div>
      </div>
    </section>
  );
};
