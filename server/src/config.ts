import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export interface AppConfig {
  host: string;
  port: number;
  hostName: string;
  dataDir: string;
  jwtSecret: string;
  agyBin: string;
  agyProxy: string;
  defaultWorkspace: string;
  allowedRoots: string[];
  vpsRelayUrl: string;
  vpsTunnelSecret: string;
  vpsNodeId: string;
  allowLocalBootstrap: boolean;
  maxConcurrentRuns: number;
}

function resolveAgyBin(): string {
  const fromEnv = (process.env.AGY_BIN || '').trim();
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(localAppData, 'agy', 'bin', 'agy.exe'),
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    'agy',
  ];
  for (const c of candidates) {
    if (c === 'agy' || fs.existsSync(c)) return c;
  }
  return 'agy';
}

function ensureJwtSecret(dataDir: string): string {
  const fromEnv = (process.env.JWT_SECRET || '').trim();
  if (fromEnv.length >= 24) return fromEnv;

  fs.mkdirSync(dataDir, { recursive: true });
  const secretFile = path.join(dataDir, 'runtime-secret.json');
  try {
    if (fs.existsSync(secretFile)) {
      const parsed = JSON.parse(fs.readFileSync(secretFile, 'utf-8')) as { jwtSecret?: string };
      if (parsed.jwtSecret && parsed.jwtSecret.length >= 32) {
        return parsed.jwtSecret;
      }
    }
  } catch {
    // Regenerate if corrupt
  }

  const generated = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(secretFile, JSON.stringify({ jwtSecret: generated, createdAt: new Date().toISOString() }, null, 2), {
    mode: 0o600,
  });
  return generated;
}

export async function probeLocalProxy(): Promise<string> {
  const explicit = (process.env.AGY_PROXY || '').trim();
  if (explicit) return explicit;

  const envProxy = (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '').trim();
  if (envProxy) return envProxy;

  return '';
}

export function loadConfig(): AppConfig {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
  fs.mkdirSync(dataDir, { recursive: true });

  const allowedRoots = (process.env.ALLOWED_ROOTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    host: process.env.HOST || '0.0.0.0',
    port: Number(process.env.PORT || 18789),
    hostName: process.env.HOST_NAME || '我的电脑',
    dataDir,
    jwtSecret: ensureJwtSecret(dataDir),
    agyBin: resolveAgyBin(),
    agyProxy: (process.env.AGY_PROXY || '').trim(),
    defaultWorkspace: process.env.DEFAULT_WORKSPACE || path.resolve(process.cwd(), '..'),
    allowedRoots,
    vpsRelayUrl: (process.env.VPS_RELAY_URL || '').trim(),
    vpsTunnelSecret: (process.env.VPS_TUNNEL_SECRET || '').trim(),
    vpsNodeId: (process.env.VPS_NODE_ID || 'main-pc').trim(),
    allowLocalBootstrap: (process.env.ALLOW_LOCAL_BOOTSTRAP || 'true').toLowerCase() !== 'false',
    maxConcurrentRuns: Math.max(1, Number(process.env.MAX_CONCURRENT_RUNS || 4)),
  };
}
