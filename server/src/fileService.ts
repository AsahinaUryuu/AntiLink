import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB max assembled file
const THUMB_THRESHOLD_BYTES = 240 * 1024; // Only compress images > 240 KB on host
const UPLOAD_RETENTION_MS = 14 * 24 * 3600_000;
const STAGING_RETENTION_MS = 3600_000;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const TEXT_PREVIEW_EXTS = new Set([
  '.txt', '.md', '.json', '.ts', '.tsx', '.js', '.jsx', '.css', '.html', '.xml',
  '.yaml', '.yml', '.py', '.ps1', '.sh', '.bat', '.java', '.kt', '.gradle', '.toml',
  '.ini', '.cfg', '.log', '.csv', '.sql', '.cs', '.c', '.cpp', '.h', '.go', '.rs',
]);

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.apk': 'application/vnd.android.package-archive',
  '.zip': 'application/zip',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.tsx': 'text/plain; charset=utf-8',
};

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.env.local',
  'auth-store.json',
  'runtime-secret.json',
  'id_rsa',
  'id_ed25519',
]);

export function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

export function isImageFile(filePath: string): boolean {
  return IMAGE_EXTS.has(path.extname(filePath).toLowerCase());
}

export function isTextPreviewable(filePath: string): boolean {
  return TEXT_PREVIEW_EXTS.has(path.extname(filePath).toLowerCase());
}

function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  const clean = base.replace(/^\.+/, '').slice(0, 96);
  return clean || 'upload.bin';
}

function toDateFolder(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class FileService {
  private readonly uploadsRoot: string;
  private readonly stagingRoot: string;
  private readonly thumbCacheRoot: string;
  private readonly repoRoot: string;
  private readonly signingSecret: string;

  constructor(dataDir: string, signingSecret: string) {
    this.uploadsRoot = path.join(dataDir, 'uploads');
    this.stagingRoot = path.join(this.uploadsRoot, '.staging');
    this.thumbCacheRoot = path.join(dataDir, 'thumb-cache');
    this.repoRoot = path.resolve(dataDir, '..', '..');
    this.signingSecret = signingSecret;
  }

  public getUploadsRoot(): string {
    return this.uploadsRoot;
  }

  public signAccess(purpose: 'file' | 'apk', filePath: string, ttlSeconds = 1800): { exp: string; sig: string } {
    const exp = String(Math.floor(Date.now() / 1000) + ttlSeconds);
    const normPath = path.resolve(filePath).toLowerCase();
    const sig = crypto
      .createHmac('sha256', this.signingSecret)
      .update(`${purpose}:${normPath}:${exp}`)
      .digest('hex');
    return { exp, sig };
  }

  public verifyAccess(purpose: 'file' | 'apk', filePath: string, expStr: string, sig: string): boolean {
    if (!expStr || !sig) return false;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || Math.floor(Date.now() / 1000) > exp) return false;
    const normPath = path.resolve(filePath).toLowerCase();
    const expected = crypto
      .createHmac('sha256', this.signingSecret)
      .update(`${purpose}:${normPath}:${expStr}`)
      .digest('hex');
    const a = Buffer.from(expected, 'utf-8');
    const b = Buffer.from(sig, 'utf-8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  public buildSignedFileUrls(filePath: string): { previewUrl: string; downloadUrl: string } {
    const resolved = path.resolve(filePath);
    const { exp, sig } = this.signAccess('file', resolved, 3600);
    const base = `/api/files/content?path=${encodeURIComponent(resolved)}&exp=${exp}&sig=${sig}`;
    return {
      previewUrl: `${base}&mode=thumb`,
      downloadUrl: `${base}&mode=raw&download=1`,
    };
  }

  public isFileReadable(targetPath: string, allowedRoots: string[]): boolean {
    if (!targetPath) return false;
    const resolved = path.resolve(targetPath);
    const lower = resolved.toLowerCase();
    const base = path.basename(resolved).toLowerCase();
    const ext = path.extname(resolved).toLowerCase();

    if (SENSITIVE_BASENAMES.has(base) || ext === '.pem' || ext === '.key' || ext === '.jks') {
      return false;
    }

    const extraAllowed = [
      this.uploadsRoot,
      path.join(this.repoRoot, 'dist-apk'),
      path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
      path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
    ];

    const roots = allowedRoots.length > 0 ? [...allowedRoots, ...extraAllowed] : [];
    if (roots.length === 0) return true;
    return roots.some((root) => {
      const normRoot = path.resolve(root).toLowerCase();
      return lower === normRoot || lower.startsWith(normRoot + path.sep);
    });
  }

  public resolveCandidateFilePath(rawPath: string, workspacePath?: string): string {
    let cleaned = (rawPath || '').trim();
    if (!cleaned) return '';
    // Strip file:// URI prefix and #L123-L456 line anchors
    cleaned = cleaned.replace(/#L\d+(?:-L?\d+)?$/i, '');
    if (/^file:\/\//i.test(cleaned)) {
      try {
        cleaned = decodeURIComponent(cleaned.replace(/^file:\/\/\/?/i, ''));
      } catch {
        cleaned = cleaned.replace(/^file:\/\/\/?/i, '');
      }
    }
    if (/^[a-zA-Z]:\//.test(cleaned)) {
      cleaned = cleaned[0].toUpperCase() + cleaned.slice(1).replace(/\//g, '\\');
    }
    if (path.isAbsolute(cleaned)) {
      return path.resolve(cleaned);
    }
    if (workspacePath) {
      return path.resolve(workspacePath, cleaned);
    }
    return path.resolve(this.repoRoot, cleaned);
  }

  public saveUploadChunk(params: {
    uploadId: string;
    chunkIndex: number;
    totalChunks: number;
    filename: string;
    mimeType?: string;
    dataBase64: string;
  }): {
    done: boolean;
    receivedChunks: number;
    totalChunks: number;
    file?: {
      path: string;
      name: string;
      size: number;
      mimeType: string;
      isImage: boolean;
      previewUrl: string;
      downloadUrl: string;
    };
  } {
    const uploadId = params.uploadId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (!uploadId) throw new Error('无效的上传标识 uploadId');

    const totalChunks = Math.max(1, Math.min(32, Math.floor(params.totalChunks || 1)));
    const chunkIndex = Math.floor(params.chunkIndex || 0);
    if (chunkIndex < 0 || chunkIndex >= totalChunks) {
      throw new Error('分片索引越界');
    }

    const buf = Buffer.from(params.dataBase64 || '', 'base64');
    if (buf.length === 0) throw new Error('上传数据为空');
    if (buf.length > 4 * 1024 * 1024) throw new Error('单个分片不能超过 4MB');

    const safeName = sanitizeFilename(params.filename);

    // Fast path: single-chunk upload writes straight to final location (zero staging overhead!)
    if (totalChunks === 1) {
      const dateDir = path.join(this.uploadsRoot, toDateFolder(new Date()));
      fs.mkdirSync(dateDir, { recursive: true });
      const finalName = `${crypto.randomBytes(4).toString('hex')}_${safeName}`;
      const finalPath = path.join(dateDir, finalName);
      fs.writeFileSync(finalPath, buf);
      this.pruneOldFilesAsync();

      const mime = params.mimeType || getMimeType(finalPath);
      const urls = this.buildSignedFileUrls(finalPath);
      return {
        done: true,
        receivedChunks: 1,
        totalChunks: 1,
        file: {
          path: finalPath,
          name: safeName,
          size: buf.length,
          mimeType: mime,
          isImage: isImageFile(finalPath) || mime.startsWith('image/'),
          ...urls,
        },
      };
    }

    // Multi-chunk path for large original images / PDFs / archives
    const stageDir = path.join(this.stagingRoot, uploadId);
    fs.mkdirSync(stageDir, { recursive: true });
    fs.writeFileSync(path.join(stageDir, `part-${String(chunkIndex).padStart(4, '0')}`), buf);

    let received = 0;
    let totalSize = 0;
    for (let i = 0; i < totalChunks; i++) {
      const p = path.join(stageDir, `part-${String(i).padStart(4, '0')}`);
      if (fs.existsSync(p)) {
        received += 1;
        totalSize += fs.statSync(p).size;
      }
    }

    if (totalSize > MAX_UPLOAD_BYTES) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      throw new Error('文件总大小不能超过 25MB');
    }

    if (received < totalChunks) {
      return { done: false, receivedChunks: received, totalChunks };
    }

    const dateDir = path.join(this.uploadsRoot, toDateFolder(new Date()));
    fs.mkdirSync(dateDir, { recursive: true });
    const finalName = `${crypto.randomBytes(4).toString('hex')}_${safeName}`;
    const finalPath = path.join(dateDir, finalName);

    const parts: Buffer[] = [];
    for (let i = 0; i < totalChunks; i++) {
      parts.push(fs.readFileSync(path.join(stageDir, `part-${String(i).padStart(4, '0')}`)));
    }
    const assembled = Buffer.concat(parts);
    fs.writeFileSync(finalPath, assembled);
    fs.rmSync(stageDir, { recursive: true, force: true });
    this.pruneOldFilesAsync();

    const mime = params.mimeType || getMimeType(finalPath);
    const urls = this.buildSignedFileUrls(finalPath);
    return {
      done: true,
      receivedChunks: totalChunks,
      totalChunks,
      file: {
        path: finalPath,
        name: safeName,
        size: assembled.length,
        mimeType: mime,
        isImage: isImageFile(finalPath) || mime.startsWith('image/'),
        ...urls,
      },
    };
  }

  /**
   * Serve a fast cached WebP thumbnail for large computer-side images (>240KB) so phone previews open rapidly over VPS.
   */
  public async getFastImagePreview(
    filePath: string,
    maxWidth = 1280,
  ): Promise<{ filePath: string; mimeType: string; cached: boolean }> {
    const stat = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    if (!IMAGE_EXTS.has(ext) || ext === '.gif' || stat.size <= THUMB_THRESHOLD_BYTES) {
      return { filePath, mimeType: getMimeType(filePath), cached: false };
    }

    const clampedW = Math.max(320, Math.min(1920, Math.floor(maxWidth || 1280)));
    const hash = crypto
      .createHash('sha1')
      .update(`${filePath}|${stat.mtimeMs}|${stat.size}|${clampedW}`)
      .digest('hex');
    fs.mkdirSync(this.thumbCacheRoot, { recursive: true });
    const cacheFile = path.join(this.thumbCacheRoot, `${hash}.webp`);
    if (fs.existsSync(cacheFile)) {
      return { filePath: cacheFile, mimeType: 'image/webp', cached: true };
    }

    const tmpFile = `${cacheFile}.tmp-${process.pid}-${Date.now()}`;
    const pyScript = [
      'import sys',
      'from PIL import Image, ImageOps',
      'src, dst, max_w = sys.argv[1], sys.argv[2], int(sys.argv[3])',
      'with Image.open(src) as im:',
      '  im = ImageOps.exif_transpose(im)',
      '  if im.width > max_w or im.height > max_w:',
      '    im.thumbnail((max_w, max_w), Image.Resampling.LANCZOS)',
      '  if im.mode not in ("RGB", "RGBA"):',
      '    im = im.convert("RGB")',
      '  im.save(dst, format="WEBP", quality=82, method=4)',
    ].join('\n');

    try {
      await execFileAsync('python', ['-X', 'utf8', '-c', pyScript, filePath, tmpFile, String(clampedW)], {
        timeout: 8000,
      });
      if (fs.existsSync(tmpFile)) {
        const thumbStat = fs.statSync(tmpFile);
        if (thumbStat.size > 0 && thumbStat.size < stat.size) {
          fs.renameSync(tmpFile, cacheFile);
          return { filePath: cacheFile, mimeType: 'image/webp', cached: true };
        }
        fs.rmSync(tmpFile, { force: true });
      }
    } catch {
      try {
        if (fs.existsSync(tmpFile)) fs.rmSync(tmpFile, { force: true });
      } catch {
        // ignore
      }
    }

    return { filePath, mimeType: getMimeType(filePath), cached: false };
  }

  public getLatestApkInfo(): {
    available: boolean;
    filename: string;
    size: number;
    updatedAt: string | null;
    filePath: string;
    downloadUrl: string | null;
  } {
    const candidatePaths: string[] = [];
    const releasesDir = path.join(this.repoRoot, 'releases');
    try {
      if (fs.existsSync(releasesDir)) {
        const apks = fs
          .readdirSync(releasesDir)
          .filter((f) => f.toLowerCase().endsWith('.apk'))
          .map((f) => path.join(releasesDir, f))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
        candidatePaths.push(...apks);
      }
    } catch {
      // ignore
    }
    candidatePaths.push(path.join(this.repoRoot, 'dist-apk', 'AntiLink-debug.apk'));

    for (const apkPath of candidatePaths) {
      try {
        if (fs.existsSync(apkPath)) {
          const stat = fs.statSync(apkPath);
          const { exp, sig } = this.signAccess('apk', apkPath, 900);
          return {
            available: true,
            filename: path.basename(apkPath),
            size: stat.size,
            updatedAt: new Date(stat.mtimeMs).toISOString(),
            filePath: apkPath,
            downloadUrl: `/api/app/download-apk?exp=${exp}&sig=${sig}`,
          };
        }
      } catch {
        // ignore
      }
    }
    const fallbackPath = path.join(releasesDir, 'AntiLink-v1.5.0.apk');
    return {
      available: false,
      filename: path.basename(fallbackPath),
      size: 0,
      updatedAt: null,
      filePath: fallbackPath,
      downloadUrl: null,
    };
  }

  private pruneOldFilesAsync(): void {
    setTimeout(() => {
      try {
        const now = Date.now();
        if (fs.existsSync(this.stagingRoot)) {
          for (const d of fs.readdirSync(this.stagingRoot, { withFileTypes: true })) {
            const full = path.join(this.stagingRoot, d.name);
            if (now - fs.statSync(full).mtimeMs > STAGING_RETENTION_MS) {
              fs.rmSync(full, { recursive: true, force: true });
            }
          }
        }
        if (fs.existsSync(this.uploadsRoot)) {
          for (const d of fs.readdirSync(this.uploadsRoot, { withFileTypes: true })) {
            if (d.name === '.staging' || !d.isDirectory()) continue;
            const full = path.join(this.uploadsRoot, d.name);
            if (now - fs.statSync(full).mtimeMs > UPLOAD_RETENTION_MS) {
              fs.rmSync(full, { recursive: true, force: true });
            }
          }
        }
      } catch {
        // ignore background cleanup failures
      }
    }, 500).unref();
  }
}
