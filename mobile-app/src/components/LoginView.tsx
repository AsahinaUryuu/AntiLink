import React, { useEffect, useState } from 'react';
import { ChevronDown, Globe, Loader2, Lock, ShieldCheck } from 'lucide-react';
import type { ApiClient } from '../api/client';
import type { ServerNodeProfile } from '../types';
import { AntiLogo } from './AntiLogo';

interface LoginViewProps {
  api: ApiClient;
  activeNode: ServerNodeProfile;
  onOpenNodeSwitcher: () => void;
  onSuccess: () => void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  api,
  activeNode,
  onOpenNodeSwitcher,
  onSuccess,
}) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [bootstrapMode, setBootstrapMode] = useState(false);
  const [hostInfo, setHostInfo] = useState<{ hostName: string; online: boolean; needsBootstrap: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    setHostInfo(null);
    api
      .health()
      .then((h) => {
        setHostInfo({ hostName: h.hostName, online: true, needsBootstrap: h.needsBootstrap });
        setBootstrapMode(Boolean(h.needsBootstrap && h.canBootstrapHere));
      })
      .catch(() => {
        setHostInfo({ hostName: activeNode.name, online: false, needsBootstrap: false });
      });
  }, [api, activeNode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      if (bootstrapMode) {
        await api.bootstrap(username, password, displayName);
      } else {
        await api.login(username, password, needTotp ? totpCode : undefined);
      }
      onSuccess();
    } catch (err) {
      const e2 = err as Error & { code?: string };
      if (e2.code === 'TOTP_REQUIRED' || e2.code === 'TOTP_INVALID') {
        setNeedTotp(true);
      }
      const rawMsg = e2.message || '';
      if (/failed to fetch|networkerror|load failed|unable to resolve|timed out/i.test(rawMsg)) {
        setError(
          activeNode.kind === 'vps'
            ? '无法连接到 VPS 节点：请确认手机代理已开启且能访问该 VPS，同时电脑已双击启动「一键启动AntiLink.bat」；若在家里同一 Wi-Fi 下，可点上方切换为「家里局域网」。'
            : '无法连接到局域网电脑：请确认手机与电脑在同一 Wi-Fi，且电脑已双击启动「一键启动AntiLink.bat」。',
        );
      } else {
        setError(rawMsg || '连接或登录失败，请检查服务器地址与账号');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-hero">
        <div className="login-logo-box">
          <AntiLogo size={42} />
        </div>
        <div style={{ fontSize: 25, fontWeight: 850, letterSpacing: '-0.5px' }}>AntiLink</div>
        <div style={{ fontSize: 13.5, color: 'var(--text-secondary)' }}>
          Antigravity 专属移动端远程控制台
        </div>

        <button
          type="button"
          className="host-pill"
          style={{ maxWidth: '90%', marginTop: 4 }}
          onClick={onOpenNodeSwitcher}
        >
          <span className={`status-dot ${hostInfo ? (hostInfo.online ? '' : 'offline') : 'warn'}`} />
          <Globe size={13} color="var(--accent)" />
          <span>{activeNode.name}</span>
          <ChevronDown size={13} color="var(--text-muted)" />
        </button>
      </div>

      <form className="login-card" onSubmit={handleSubmit}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 16, fontWeight: 750, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {bootstrapMode ? <ShieldCheck size={17} color="var(--emerald)" /> : <Lock size={16} color="var(--accent)" />}
            {bootstrapMode ? '本机首次初始化管理员账号' : '账号安全验证登录'}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {hostInfo?.online ? '节点在线' : '等待连接'}
          </span>
        </div>

        {hostInfo?.needsBootstrap && !bootstrapMode && (
          <div className="error-banner">
            宿主机尚未创建管理员账号。为保障公网安全，请先在 Windows 电脑运行{' '}
            <code>scripts/setup-account.ps1</code> 设置账号和密码后再远程登录。
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}

        <div className="field-group">
          <label className="field-label">账号名</label>
          <input
            className="field-input"
            autoComplete="username"
            placeholder="例如 admin"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </div>

        {bootstrapMode && (
          <div className="field-group">
            <label className="field-label">界面显示昵称</label>
            <input
              className="field-input"
              placeholder="例如 我的名字（可选）"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>
        )}

        <div className="field-group">
          <label className="field-label">密码</label>
          <input
            className="field-input"
            type="password"
            autoComplete={bootstrapMode ? 'new-password' : 'current-password'}
            placeholder={bootstrapMode ? '请设置至少 8 位强密码' : '请输入登录密码'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={bootstrapMode ? 8 : 1}
            required
          />
        </div>

        {needTotp && !bootstrapMode && (
          <div className="field-group">
            <label className="field-label">二步验证码 (6 位 TOTP)</label>
            <input
              className="field-input"
              inputMode="numeric"
              maxLength={6}
              placeholder="请输入验证器 App 中的 6 位数字"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              required
            />
          </div>
        )}

        <button type="submit" className="primary-btn" disabled={loading}>
          {loading && <Loader2 size={17} className="spin" />}
          {bootstrapMode ? '创建账号并进入' : '安全登录'}
        </button>

        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.5 }}>
          连接地址：{activeNode.baseUrl || '本机同源服务'}
          <br />
          全程 HTTPS/WSS 鉴权 · 防爆破锁定 · 支持 2FA 与设备踢出
        </div>
      </form>
    </div>
  );
};
