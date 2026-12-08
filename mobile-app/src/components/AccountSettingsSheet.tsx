import React, { useEffect, useState } from 'react';
import {
  KeyRound,
  LogOut,
  Moon,
  RefreshCw,
  Shield,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
} from 'lucide-react';
import { formatResetTime, type ApiClient } from '../api/client';
import type { AuthSessionItem, DashboardData, ThemeMode, UsageSnapshot, UserInfo } from '../types';

interface AccountSettingsSheetProps {
  open: boolean;
  api: ApiClient;
  user: UserInfo | null;
  usage: UsageSnapshot | null;
  dashboard: DashboardData | null;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  onRefreshUsage: () => Promise<void>;
  onUserUpdated: (user: UserInfo) => void;
  onLogout: () => void;
  onClose: () => void;
}

export const AccountSettingsSheet: React.FC<AccountSettingsSheetProps> = ({
  open,
  api,
  user,
  usage,
  dashboard,
  theme,
  onThemeChange,
  onRefreshUsage,
  onUserUpdated,
  onLogout,
  onClose,
}) => {
  const [tab, setTab] = useState<'overview' | 'security' | 'devices'>('overview');
  const [sessions, setSessions] = useState<AuthSessionItem[]>([]);
  const [refreshingUsage, setRefreshingUsage] = useState(false);

  // Password form
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  // TOTP state
  const [totpSecret, setTotpSecret] = useState('');
  const [totpUri, setTotpUri] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [disablePwd, setDisablePwd] = useState('');
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (open && tab === 'devices') {
      api
        .listSessions()
        .then((r) => setSessions(r.sessions))
        .catch(() => {});
    }
  }, [open, tab, api]);

  if (!open) return null;

  const handleRefreshQuota = async () => {
    setRefreshingUsage(true);
    try {
      await onRefreshUsage();
    } finally {
      setRefreshingUsage(false);
    }
  };

  const handleChangePwd = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api.changePassword(curPwd, newPwd);
      setCurPwd('');
      setNewPwd('');
      setMsg({ type: 'ok', text: '密码已更新，其他已登录设备已强制下线。' });
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message });
    }
  };

  const handleBeginTotp = async () => {
    setMsg(null);
    try {
      const res = await api.beginTotpSetup();
      setTotpSecret(res.secret);
      setTotpUri(res.otpauthUrl);
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message });
    }
  };

  const handleConfirmTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api.confirmTotp(totpCode);
      setTotpSecret('');
      setTotpUri('');
      setTotpCode('');
      if (user) onUserUpdated({ ...user, totpEnabled: true });
      setMsg({ type: 'ok', text: '二步验证 (2FA) 已开启，公网登录安全性大幅提升！' });
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message });
    }
  };

  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api.disableTotp(disablePwd);
      setDisablePwd('');
      if (user) onUserUpdated({ ...user, totpEnabled: false });
      setMsg({ type: 'ok', text: '已关闭二步验证' });
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message });
    }
  };

  const handleRevoke = async (sid: string) => {
    await api.revokeSession(sid);
    setSessions((prev) => prev.filter((s) => s.id !== sid));
  };

  const quotaRows = [
    {
      name: 'Gemini 模型 · 5 小时额度',
      pct: usage?.gemini.fiveHourRemaining,
      reset: formatResetTime(usage?.gemini.fiveHourResetAt ?? null),
    },
    {
      name: 'Gemini 模型 · 每周额度',
      pct: usage?.gemini.weeklyRemaining,
      reset: formatResetTime(usage?.gemini.weeklyResetAt ?? null),
    },
    {
      name: 'Claude 模型 · 5 小时额度',
      pct: usage?.claude.fiveHourRemaining,
      reset: formatResetTime(usage?.claude.fiveHourResetAt ?? null),
    },
    {
      name: 'Claude 模型 · 每周额度',
      pct: usage?.claude.weeklyRemaining,
      reset: formatResetTime(usage?.claude.weeklyResetAt ?? null),
    },
  ];

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="user-avatar" style={{ width: 38, height: 38, fontSize: 16 }}>
              {(user?.displayName || user?.username || 'A').slice(0, 1).toUpperCase()}
            </div>
            <div>
              <div style={{ fontSize: 16, fontWeight: 750 }}>{user?.displayName || user?.username}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                @{user?.username} · {user?.totpEnabled ? '2FA 已保护' : '密码保护'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onThemeChange(theme === 'dark' ? 'light' : 'dark')}
            className="toolbar-chip"
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            {theme === 'dark' ? '浅色' : '深色'}
          </button>
        </div>

        {/* Sub tabs */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: 6,
            padding: 4,
            borderRadius: 14,
            background: 'var(--bg-sheet-card)',
            border: '1px solid var(--border-card)',
            marginBottom: 14,
          }}
        >
          {[
            { id: 'overview', label: '配额与节点' },
            { id: 'security', label: '账号安全' },
            { id: 'devices', label: '登录设备' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id as 'overview' | 'security' | 'devices');
                setMsg(null);
              }}
              style={{
                height: 32,
                borderRadius: 10,
                fontSize: 12.5,
                fontWeight: 700,
                background: tab === t.id ? 'var(--accent-soft)' : 'transparent',
                color: tab === t.id ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {msg && (
          <div className={msg.type === 'ok' ? 'ok-banner' : 'error-banner'} style={{ marginBottom: 12 }}>
            {msg.text}
          </div>
        )}

        {tab === 'overview' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="sheet-list-card">
              <div
                style={{
                  padding: '11px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  borderBottom: '1px solid var(--border-card)',
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 700 }}>Antigravity 实时额度</span>
                <button
                  type="button"
                  onClick={handleRefreshQuota}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--accent-text)' }}
                >
                  <RefreshCw size={13} className={refreshingUsage ? 'spin' : ''} /> 刷新
                </button>
              </div>
              {quotaRows.map((row) => {
                const pct = row.pct ?? 0;
                const low = row.pct !== null && row.pct !== undefined && row.pct <= 20;
                return (
                  <div key={row.name} style={{ padding: '11px 14px', borderBottom: '1px solid var(--border-card)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 5 }}>
                      <span style={{ fontWeight: 600 }}>{row.name}</span>
                      <span className={`quota-pill ${low ? 'low' : ''}`}>
                        {row.pct === null || row.pct === undefined ? '--' : `${row.pct}%`}
                      </span>
                    </div>
                    <div
                      style={{
                        height: 6,
                        borderRadius: 999,
                        background: 'var(--bg-card-subtle)',
                        overflow: 'hidden',
                        marginBottom: 4,
                      }}
                    >
                      <div
                        style={{
                          width: `${Math.min(100, Math.max(0, pct))}%`,
                          height: '100%',
                          background: low ? 'var(--danger)' : 'var(--accent-grad)',
                          borderRadius: 999,
                        }}
                      />
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{row.reset}</div>
                  </div>
                );
              })}
            </div>

            {dashboard && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 16,
                  background: 'var(--bg-sheet-card)',
                  border: '1px solid var(--border-card)',
                  fontSize: 12.5,
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <div>
                  宿主机：<strong>{dashboard.host.name}</strong> ({dashboard.host.hostname})
                </div>
                <div>
                  VPS 中转隧道：
                  <strong style={{ color: dashboard.host.tunnel.state === 'connected' ? 'var(--emerald)' : 'var(--text-primary)' }}>
                    {dashboard.host.tunnel.state === 'connected'
                      ? '已加密连接'
                      : dashboard.host.tunnel.state === 'disabled'
                        ? '未配置 (局域网直连模式)'
                        : dashboard.host.tunnel.state}
                  </strong>
                </div>
              </div>
            )}

            <button
              type="button"
              className="secondary-btn"
              style={{ color: 'var(--danger-text)', borderColor: 'var(--danger-soft)' }}
              onClick={() => {
                onClose();
                onLogout();
              }}
            >
              <LogOut size={15} />
              退出当前账号
            </button>
          </div>
        )}

        {tab === 'security' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* 2FA Card */}
            <div
              style={{
                padding: 14,
                borderRadius: 16,
                background: 'var(--bg-sheet-card)',
                border: '1px solid var(--border-card)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 14, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {user?.totpEnabled ? <ShieldCheck size={16} color="var(--emerald)" /> : <Shield size={16} color="var(--accent)" />}
                  二步验证 (TOTP 2FA)
                </span>
                <span className="quota-pill">{user?.totpEnabled ? '已启用' : '未启用'}</span>
              </div>

              {!user?.totpEnabled && !totpSecret && (
                <>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    强烈建议在公网 VPS 访问时开启！支持 Google Authenticator / Microsoft Authenticator / 1Password。
                  </div>
                  <button type="button" className="primary-btn" style={{ height: 40, fontSize: 13.5 }} onClick={handleBeginTotp}>
                    生成 2FA 密钥
                  </button>
                </>
              )}

              {!user?.totpEnabled && totpSecret && (
                <form onSubmit={handleConfirmTotp} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    请将下方密钥添加到你的验证器 App，再输入生成的 6 位验证码：
                  </div>
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: 'var(--bg-card-subtle)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 13,
                      fontWeight: 700,
                      wordBreak: 'break-all',
                    }}
                  >
                    {totpSecret}
                  </div>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ height: 34, fontSize: 12 }}
                    onClick={() => navigator.clipboard?.writeText(totpUri)}
                  >
                    复制 otpauth 链接
                  </button>
                  <input
                    className="field-input"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="输入 6 位动态验证码"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    required
                  />
                  <button type="submit" className="primary-btn" style={{ height: 40, fontSize: 13.5 }}>
                    验证并开启 2FA
                  </button>
                </form>
              )}

              {user?.totpEnabled && (
                <form onSubmit={handleDisableTotp} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <input
                    className="field-input"
                    type="password"
                    placeholder="输入当前登录密码以关闭 2FA"
                    value={disablePwd}
                    onChange={(e) => setDisablePwd(e.target.value)}
                    required
                  />
                  <button type="submit" className="secondary-btn" style={{ color: 'var(--danger-text)', height: 38 }}>
                    关闭二步验证
                  </button>
                </form>
              )}
            </div>

            {/* Password change card */}
            <form
              onSubmit={handleChangePwd}
              style={{
                padding: 14,
                borderRadius: 16,
                background: 'var(--bg-sheet-card)',
                border: '1px solid var(--border-card)',
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
              }}
            >
              <div style={{ fontSize: 14, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <KeyRound size={15} color="var(--accent)" />
                修改登录密码
              </div>
              <input
                className="field-input"
                type="password"
                placeholder="当前密码"
                value={curPwd}
                onChange={(e) => setCurPwd(e.target.value)}
                required
              />
              <input
                className="field-input"
                type="password"
                placeholder="新密码（至少 8 位）"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                minLength={8}
                required
              />
              <button type="submit" className="primary-btn" style={{ height: 40, fontSize: 13.5 }}>
                更新密码并踢出其他设备
              </button>
            </form>
          </div>
        )}

        {tab === 'devices' && (
          <div className="sheet-list-card">
            {sessions.length === 0 && (
              <div style={{ padding: 18, textAlign: 'center', fontSize: 13, color: 'var(--text-muted)' }}>
                暂无活动设备记录
              </div>
            )}
            {sessions.map((s) => (
              <div key={s.id} className="sheet-list-item" style={{ cursor: 'default' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <Smartphone size={17} color={s.current ? 'var(--emerald)' : 'var(--accent)'} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                      {s.deviceName} {s.current ? '(本机)' : ''}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      IP: {s.ip} · {new Date(s.lastActiveAt).toLocaleString('zh-CN')}
                    </div>
                  </div>
                </div>
                {!s.current && (
                  <button
                    type="button"
                    onClick={() => void handleRevoke(s.id)}
                    style={{
                      padding: '5px 9px',
                      borderRadius: 10,
                      background: 'var(--danger-soft)',
                      color: 'var(--danger-text)',
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <Trash2 size={13} />
                    踢下线
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
