import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  passwordSalt: string;
  passwordHash: string;
  totpEnabled: boolean;
  totpSecret?: string;
  pendingTotpSecret?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  refreshHash: string;
  deviceName: string;
  ip: string;
  userAgent: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  revoked: boolean;
}

export interface AccessTokenPayload {
  sub: string;
  username: string;
  displayName: string;
  sid: string;
  iat: number;
  exp: number;
}

interface AuthStoreData {
  users: UserRecord[];
  sessions: SessionRecord[];
}

interface RateLimitBucket {
  failures: number[];
  lockedUntil: number;
}

const ACCESS_TOKEN_TTL_SEC = 2 * 60 * 60; // 2 hours
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_LOGIN_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_MS = 15 * 60 * 1000;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str: string): Buffer {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpCode(secretBase32: string, stepOffset = 0): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return code.toString().padStart(6, '0');
}

export function verifyTotp(secretBase32: string, inputCode: string): boolean {
  const normalized = inputCode.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) return false;
  for (const offset of [-1, 0, 1]) {
    const expected = generateTotpCode(secretBase32, offset);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(normalized))) {
      return true;
    }
  }
  return false;
}

function hashPassword(password: string, saltHex: string): string {
  const derived = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64, {
    N: 16384,
    r: 8,
    p: 1,
  });
  return derived.toString('hex');
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export class AuthService {
  private readonly storePath: string;
  private readonly jwtSecret: string;
  private data: AuthStoreData = { users: [], sessions: [] };
  private readonly rateLimits = new Map<string, RateLimitBucket>();

  constructor(dataDir: string, jwtSecret: string) {
    this.storePath = path.join(dataDir, 'auth-store.json');
    this.jwtSecret = jwtSecret;
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.storePath)) {
        const raw = JSON.parse(fs.readFileSync(this.storePath, 'utf-8')) as AuthStoreData;
        this.data = {
          users: Array.isArray(raw.users) ? raw.users : [],
          sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
        };
      }
    } catch {
      this.data = { users: [], sessions: [] };
    }
  }

  private save(): void {
    const dir = path.dirname(this.storePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.storePath);
  }

  public hasUsers(): boolean {
    return this.data.users.length > 0;
  }

  public createUser(username: string, password: string, displayName?: string): UserRecord {
    const cleanUser = username.trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(cleanUser)) {
      throw new Error('用户名需为 3~32 位字母、数字、下划线或点号');
    }
    if (password.length < 8) {
      throw new Error('密码长度至少需要 8 位字符');
    }
    if (this.data.users.some((u) => u.username === cleanUser)) {
      throw new Error('该用户名已存在');
    }

    const salt = crypto.randomBytes(32).toString('hex');
    const hash = hashPassword(password, salt);
    const now = new Date().toISOString();
    const record: UserRecord = {
      id: crypto.randomUUID(),
      username: cleanUser,
      displayName: (displayName || username).trim() || cleanUser,
      passwordSalt: salt,
      passwordHash: hash,
      totpEnabled: false,
      createdAt: now,
      updatedAt: now,
    };
    this.data.users.push(record);
    this.save();
    return record;
  }

  public resetPassword(username: string, newPassword: string): void {
    if (newPassword.length < 8) {
      throw new Error('新密码长度至少需要 8 位字符');
    }
    const cleanUser = username.trim().toLowerCase();
    const user = this.data.users.find((u) => u.username === cleanUser);
    if (!user) throw new Error('用户不存在');

    const salt = crypto.randomBytes(32).toString('hex');
    user.passwordSalt = salt;
    user.passwordHash = hashPassword(newPassword, salt);
    user.updatedAt = new Date().toISOString();
    // Revoke existing sessions on password reset
    for (const s of this.data.sessions) {
      if (s.userId === user.id) s.revoked = true;
    }
    this.save();
  }

  public checkRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const bucket = this.rateLimits.get(key);
    if (!bucket) return { allowed: true, retryAfterSec: 0 };
    if (bucket.lockedUntil > now) {
      return { allowed: false, retryAfterSec: Math.ceil((bucket.lockedUntil - now) / 1000) };
    }
    bucket.failures = bucket.failures.filter((t) => now - t < FAILURE_WINDOW_MS);
    return { allowed: true, retryAfterSec: 0 };
  }

  private recordFailure(key: string): void {
    const now = Date.now();
    const bucket = this.rateLimits.get(key) || { failures: [], lockedUntil: 0 };
    bucket.failures = bucket.failures.filter((t) => now - t < FAILURE_WINDOW_MS);
    bucket.failures.push(now);
    if (bucket.failures.length >= MAX_LOGIN_FAILURES) {
      bucket.lockedUntil = now + LOCKOUT_MS;
      bucket.failures = [];
    }
    this.rateLimits.set(key, bucket);
  }

  private clearFailures(key: string): void {
    this.rateLimits.delete(key);
  }

  public login(params: {
    username: string;
    password: string;
    totpCode?: string;
    deviceName?: string;
    ip: string;
    userAgent: string;
  }): {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    user: { id: string; username: string; displayName: string; totpEnabled: boolean };
    sessionId: string;
  } {
    const cleanUser = params.username.trim().toLowerCase();
    const ipKey = `ip:${params.ip}`;
    const userKey = `user:${cleanUser}`;

    for (const k of [ipKey, userKey]) {
      const lim = this.checkRateLimit(k);
      if (!lim.allowed) {
        const err = new Error(`尝试次数过多，请 ${lim.retryAfterSec} 秒后重试`) as Error & { statusCode?: number };
        err.statusCode = 429;
        throw err;
      }
    }

    const user = this.data.users.find((u) => u.username === cleanUser);
    let passwordOk = false;
    if (user) {
      const candidate = hashPassword(params.password, user.passwordSalt);
      passwordOk = crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(user.passwordHash, 'hex'));
    }

    if (!user || !passwordOk) {
      this.recordFailure(ipKey);
      this.recordFailure(userKey);
      const err = new Error('账号或密码错误') as Error & { statusCode?: number };
      err.statusCode = 401;
      throw err;
    }

    if (user.totpEnabled && user.totpSecret) {
      if (!params.totpCode) {
        const err = new Error('需要 6 位二步验证码 (2FA)') as Error & { statusCode?: number; code?: string };
        err.statusCode = 401;
        err.code = 'TOTP_REQUIRED';
        throw err;
      }
      if (!verifyTotp(user.totpSecret, params.totpCode)) {
        this.recordFailure(ipKey);
        this.recordFailure(userKey);
        const err = new Error('二步验证码错误或已过期') as Error & { statusCode?: number; code?: string };
        err.statusCode = 401;
        err.code = 'TOTP_INVALID';
        throw err;
      }
    }

    this.clearFailures(ipKey);
    this.clearFailures(userKey);

    const refreshToken = crypto.randomBytes(48).toString('hex');
    const now = new Date();
    const session: SessionRecord = {
      id: crypto.randomUUID(),
      userId: user.id,
      refreshHash: sha256Hex(refreshToken),
      deviceName: (params.deviceName || 'Android 设备').slice(0, 64),
      ip: params.ip,
      userAgent: params.userAgent.slice(0, 180),
      createdAt: now.toISOString(),
      lastActiveAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS).toISOString(),
      revoked: false,
    };

    // Prune expired/revoked sessions older than 7 days
    this.data.sessions = this.data.sessions.filter(
      (s) => !s.revoked && new Date(s.expiresAt).getTime() > Date.now(),
    );
    this.data.sessions.push(session);
    this.save();

    const accessToken = this.signAccessToken(user, session.id);
    return {
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        totpEnabled: user.totpEnabled,
      },
      sessionId: session.id,
    };
  }

  public refresh(refreshToken: string, ip: string): {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    user: { id: string; username: string; displayName: string; totpEnabled: boolean };
  } {
    const hash = sha256Hex(refreshToken);
    const session = this.data.sessions.find((s) => s.refreshHash === hash && !s.revoked);
    if (!session || new Date(session.expiresAt).getTime() <= Date.now()) {
      const err = new Error('登录凭证已失效，请重新登录') as Error & { statusCode?: number };
      err.statusCode = 401;
      throw err;
    }

    const user = this.data.users.find((u) => u.id === session.userId);
    if (!user) {
      const err = new Error('用户不存在') as Error & { statusCode?: number };
      err.statusCode = 401;
      throw err;
    }

    // Rotate refresh token
    const nextRefresh = crypto.randomBytes(48).toString('hex');
    session.refreshHash = sha256Hex(nextRefresh);
    session.lastActiveAt = new Date().toISOString();
    session.ip = ip;
    this.save();

    return {
      accessToken: this.signAccessToken(user, session.id),
      refreshToken: nextRefresh,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        totpEnabled: user.totpEnabled,
      },
    };
  }

  public signAccessToken(user: UserRecord, sessionId: string): string {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload: AccessTokenPayload = {
      sub: user.id,
      username: user.username,
      displayName: user.displayName,
      sid: sessionId,
      iat: nowSec,
      exp: nowSec + ACCESS_TOKEN_TTL_SEC,
    };
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const sig = crypto
      .createHmac('sha256', this.jwtSecret)
      .update(`${header}.${encodedPayload}`)
      .digest();
    return `${header}.${encodedPayload}.${base64UrlEncode(sig)}`;
  }

  public verifyAccessToken(token: string): AccessTokenPayload | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const [header, payloadStr, sigStr] = parts;
      const expected = crypto
        .createHmac('sha256', this.jwtSecret)
        .update(`${header}.${payloadStr}`)
        .digest();
      const actual = base64UrlDecode(sigStr);
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        return null;
      }
      const payload = JSON.parse(base64UrlDecode(payloadStr).toString('utf-8')) as AccessTokenPayload;
      if (payload.exp <= Math.floor(Date.now() / 1000)) return null;

      // Ensure session has not been revoked
      const session = this.data.sessions.find((s) => s.id === payload.sid && !s.revoked);
      if (!session) return null;
      return payload;
    } catch {
      return null;
    }
  }

  public getUserById(userId: string): UserRecord | undefined {
    return this.data.users.find((u) => u.id === userId);
  }

  public updateDisplayName(userId: string, displayName: string): UserRecord {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('用户不存在');
    user.displayName = displayName.trim().slice(0, 32) || user.username;
    user.updatedAt = new Date().toISOString();
    this.save();
    return user;
  }

  public changePassword(userId: string, currentPassword: string, newPassword: string, keepSessionId?: string): void {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('用户不存在');
    const candidate = hashPassword(currentPassword, user.passwordSalt);
    if (!crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(user.passwordHash, 'hex'))) {
      throw new Error('当前密码不正确');
    }
    if (newPassword.length < 8) {
      throw new Error('新密码长度至少需要 8 位字符');
    }
    const salt = crypto.randomBytes(32).toString('hex');
    user.passwordSalt = salt;
    user.passwordHash = hashPassword(newPassword, salt);
    user.updatedAt = new Date().toISOString();
    for (const s of this.data.sessions) {
      if (s.userId === userId && s.id !== keepSessionId) s.revoked = true;
    }
    this.save();
  }

  public beginTotpSetup(userId: string): { secret: string; otpauthUrl: string } {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('用户不存在');
    const secret = base32Encode(crypto.randomBytes(20));
    user.pendingTotpSecret = secret;
    this.save();
    const label = encodeURIComponent(`AntiLink:${user.username}`);
    const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=AntiLink&digits=6&period=30`;
    return { secret, otpauthUrl };
  }

  public confirmTotpSetup(userId: string, code: string): void {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user || !user.pendingTotpSecret) throw new Error('请先发起二步验证绑定');
    if (!verifyTotp(user.pendingTotpSecret, code)) {
      throw new Error('6 位验证码校验失败，请检查设备时间后重试');
    }
    user.totpSecret = user.pendingTotpSecret;
    user.pendingTotpSecret = undefined;
    user.totpEnabled = true;
    user.updatedAt = new Date().toISOString();
    this.save();
  }

  public disableTotp(userId: string, password: string): void {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('用户不存在');
    const candidate = hashPassword(password, user.passwordSalt);
    if (!crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(user.passwordHash, 'hex'))) {
      throw new Error('密码错误');
    }
    user.totpEnabled = false;
    user.totpSecret = undefined;
    user.pendingTotpSecret = undefined;
    user.updatedAt = new Date().toISOString();
    this.save();
  }

  public listSessions(userId: string, currentSessionId?: string) {
    return this.data.sessions
      .filter((s) => s.userId === userId && !s.revoked && new Date(s.expiresAt).getTime() > Date.now())
      .sort((a, b) => new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime())
      .map((s) => ({
        id: s.id,
        deviceName: s.deviceName,
        ip: s.ip,
        userAgent: s.userAgent,
        createdAt: s.createdAt,
        lastActiveAt: s.lastActiveAt,
        current: s.id === currentSessionId,
      }));
  }

  public revokeSession(userId: string, sessionId: string): boolean {
    const session = this.data.sessions.find((s) => s.userId === userId && s.id === sessionId);
    if (!session) return false;
    session.revoked = true;
    this.save();
    return true;
  }
}
