import React, { useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Download,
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
import { formatRelativeTime, formatResetTime, type ApiClient } from '../api/client';
import type { ApkInfoResponse, AuthSessionItem, DashboardData, ThemeMode, UsageSnapshot, UserInfo } from '../types';
import { formatBytes } from '../utils/imageFast';
import {
  ensureNotificationPermission,
  isNotificationsEnabled,
  sendTestNotification,
  setNotificationsEnabled,
} from '../utils/notifications';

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
  const [apkInfo, setApkInfo] = useState<ApkInfoResponse | null>(null);
  const [loadingApk, setLoadingApk] = useState(false);
  const [notifEnabled, setNotifEnabled] = useState<boolean>(isNotificationsEnabled);
  const [testingNotif, setTestingNotif] = useState(false);
  const [reloadingHost, setReloadingHost] = useState(false);
  const [refreshingDesktop, setRefreshingDesktop] = useState(false);
  const [autoRefreshDesktop, setAutoRefreshDesktop] = useState(true);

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
    if (open && tab === 'overview') {
      setLoadingApk(true);
      api
        .getLatestApkInfo()
        .then((r) => setApkInfo(r))
        .catch(() => setApkInfo(null))
        .finally(() => setLoadingApk(false));
      api
        .getDesktopSyncSettings()
        .then((r) => setAutoRefreshDesktop(r.autoRefreshDesktop))
        .catch(() => {});
    }
  }, [open, tab, api]);

  if (!open) return null;

  const handleToggleNotif = async () => {
    setMsg(null);
    if (!notifEnabled) {
      const granted = await ensureNotificationPermission();
      setNotificationsEnabled(true);
      setNotifEnabled(true);
      setMsg(
        granted
          ? { type: 'ok', text: '已开启后台任务通知，任务完成或报错时会及时提醒' }
          : { type: 'err', text: '已开启开关，但系统通知权限未授予，请在手机系统设置中允许 AntiLink 发送通知' },
      );
    } else {
      setNotificationsEnabled(false);
      setNotifEnabled(false);
      setMsg({ type: 'ok', text: '已关闭后台任务通知' });
    }
  };

  const handleTestNotif = async () => {
    setTestingNotif(true);
    setMsg(null);
    try {
      const ok = await sendTestNotification();
      setMsg(
        ok
          ? { type: 'ok', text: '测试通知已发送，请留意手机顶部通知栏' }
          : { type: 'err', text: '通知权限未授予，请在系统设置中允许通知后重试' },
      );
    } finally {
      setTestingNotif(false);
    }
  };

  const handleDownloadApk = () => {
    if (!apkInfo?.downloadUrl) return;
    const url = api.resolveUrl(apkInfo.downloadUrl);
    window.open(url, '_blank', 'noopener,noreferrer');
    setMsg({ type: 'ok', text: `正在下载 ${apkInfo.filename}，下载完成后点击即可覆盖安装` });
  };

  const handleReloadHost = async () => {
    setReloadingHost(true);
    setMsg(null);
    try {
      const res = await api.reloadHost();
      setMsg({ type: 'ok', text: res.message || '宿主机正在平滑重启，约 5 秒内恢复在线' });
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message });
    } finally {
      setReloadingHost(false);
    }
  };

  const handleRefreshDesktop = async () => {
    setRefreshingDesktop(true);
    setMsg(null);
    try {
      const res = await api.refreshDesktopApp(false);
      setMsg({ type: res.ok ? 'ok' : 'err', text: res.message });
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message });
    } finally {
      setRefreshingDesktop(false);
    }
  };

  const handleToggleAutoRefreshDesktop = async () => {
    const next = !autoRefreshDesktop;
    setAutoRefreshDesktop(next);
    try {
      const res = await api.updateDesktopSyncSettings(next);
      setAutoRefreshDesktop(res.autoRefreshDesktop);
      setMsg({
        type: 'ok',
        text: res.autoRefreshDesktop
          ? '已开启：电脑空闲时自动刷新 PC Antigravity 桌面端显示手机新消息'
          : '已关闭自动刷新（消息仍会写入桌面端数据库，可随时手动点击刷新）',
      });
    } catch (err) {
      setAutoRefreshDesktop(!next);
      setMsg({ type: 'err', text: (err as Error).message });
    }
  };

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
                <div
                  style={{
                    marginTop: 6,
                    paddingTop: 8,
                    borderTop: '1px solid var(--border-card)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      电脑空闲时自动刷新桌面端
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      手机每轮对话完成后自动同步项目归属并在电脑空闲时刷新 PC 界面
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoRefreshDesktop}
                    className={`toggle-switch ${autoRefreshDesktop ? 'on' : ''}`}
                    onClick={() => void handleToggleAutoRefreshDesktop()}
                  >
                    <span className="toggle-knob" />
                  </button>
                </div>
                <div style={{ marginTop: 6, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ height: 34, fontSize: 12 }}
                    disabled={refreshingDesktop}
                    onClick={() => void handleRefreshDesktop()}
                  >
                    <RefreshCw size={13} className={refreshingDesktop ? 'spin' : ''} />
                    {refreshingDesktop ? '同步刷新中...' : '同步刷新PC桌面端'}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ height: 34, fontSize: 12 }}
                    disabled={reloadingHost}
                    onClick={() => void handleReloadHost()}
                  >
                    <RefreshCw size={13} className={reloadingHost ? 'spin' : ''} />
                    {reloadingHost ? '正在请求重启...' : '平滑重启电脑服务'}
                  </button>
                </div>
              </div>
            )}

            {/* Background Task Notification Card */}
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 16,
                background: 'var(--bg-sheet-card)',
                border: '1px solid var(--border-card)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  {notifEnabled ? (
                    <Bell size={16} color="var(--accent)" style={{ flexShrink: 0 }} />
                  ) : (
                    <BellOff size={16} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                  )}
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 700 }}>后台任务完成通知</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      锁屏或切出 App 后，任务完成/报错第一时间推送提醒
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={notifEnabled}
                  className={`toggle-switch ${notifEnabled ? 'on' : ''}`}
                  onClick={() => void handleToggleNotif()}
                >
                  <span className="toggle-knob" />
                </button>
              </div>
              {notifEnabled && (
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ height: 34, fontSize: 12 }}
                  disabled={testingNotif}
                  onClick={() => void handleTestNotif()}
                >
                  <Bell size={13} />
                  {testingNotif ? '发送中...' : '发送一条测试通知'}
                </button>
              )}
            </div>

            {/* Direct APK Update Download Card (No QQ required!) */}
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 16,
                background: 'var(--bg-sheet-card)',
                border: '1px solid var(--border-card)',
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 13.5, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Download size={15} color="var(--accent)" />
                  电脑端最新安装包 (APK)
                </span>
                <button
                  type="button"
                  style={{ fontSize: 11.5, color: 'var(--accent-text)', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  onClick={() => {
                    setLoadingApk(true);
                    api
                      .getLatestApkInfo()
                      .then((r) => setApkInfo(r))
                      .catch(() => setApkInfo(null))
                      .finally(() => setLoadingApk(false));
                  }}
                >
                  <RefreshCw size={12} className={loadingApk ? 'spin' : ''} /> 检查
                </button>
              </div>
              {apkInfo?.available ? (
                <>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {apkInfo.filename} · {formatBytes(apkInfo.size)}
                    {apkInfo.updatedAt ? ` · 构建于 ${formatRelativeTime(apkInfo.updatedAt)}` : ''}
                  </div>
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ height: 38, fontSize: 13 }}
                    onClick={handleDownloadApk}
                  >
                    <Download size={14} />
                    直接下载并更新 APK
                  </button>
                </>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {loadingApk ? '正在检查电脑端最新构建...' : '当前宿主机版本暂未提供直下接口或尚未编译 APK'}
                </div>
              )}
            </div>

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
