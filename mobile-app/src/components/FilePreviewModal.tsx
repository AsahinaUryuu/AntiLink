import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, FileText, Image as ImageIcon, Loader2, X } from 'lucide-react';
import type { ApiClient } from '../api/client';
import type { ChatAttachment, FileInspectResponse } from '../types';
import { formatBytes } from '../utils/imageFast';

export interface FilePreviewTarget {
  rawPath?: string;
  label?: string;
  workspacePath?: string;
  attachment?: ChatAttachment;
}

interface FilePreviewModalProps {
  target: FilePreviewTarget | null;
  api: ApiClient;
  onClose: () => void;
  onNotify?: (text: string) => void;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  target,
  api,
  onClose,
  onNotify,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState<FileInspectResponse | null>(null);
  const [showRawImage, setShowRawImage] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!target) {
      setInfo(null);
      setError('');
      setShowRawImage(false);
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);

    // If attachment already has preview/download URLs, hydrate immediately
    if (target.attachment && (target.attachment.previewUrl || target.attachment.localPreviewUrl)) {
      const att = target.attachment;
      setInfo({
        exists: true,
        path: att.path,
        name: att.name,
        size: att.size || 0,
        mimeType: att.mimeType || '',
        isImage: Boolean(att.isImage),
        mtime: '',
        previewUrl: att.previewUrl || att.localPreviewUrl || '',
        downloadUrl: att.downloadUrl || att.previewUrl || att.localPreviewUrl || '',
      });
      setError('');
      setLoading(false);
      return () => window.removeEventListener('keydown', onKeyDown);
    }

    const pathToSign = target.rawPath || target.attachment?.path || '';
    if (!pathToSign) {
      setError('文件路径为空');
      return () => window.removeEventListener('keydown', onKeyDown);
    }

    let cancelled = false;
    setLoading(true);
    setError('');
    setInfo(null);
    api
      .signFile(pathToSign, target.workspacePath)
      .then((res) => {
        if (!cancelled) setInfo(res);
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [target, api, onClose]);

  if (!target) return null;

  const displayName = info?.name || target.attachment?.name || target.label || '文件预览';
  const imgSrc = info
    ? api.resolveUrl(showRawImage ? info.downloadUrl : info.previewUrl)
    : target.attachment?.localPreviewUrl || '';
  const downloadHref = info?.downloadUrl ? api.resolveUrl(info.downloadUrl) : '';

  const triggerDownload = () => {
    if (!downloadHref) return;
    window.open(downloadHref, '_blank', 'noopener,noreferrer');
    onNotify?.(`已开始下载 ${displayName}`);
  };

  const handleCopyText = async () => {
    if (!info?.textPreview) return;
    try {
      await navigator.clipboard.writeText(info.textPreview);
      setCopied(true);
      onNotify?.('已复制文件内容');
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel file-preview-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
            {info?.isImage ? (
              <ImageIcon size={18} color="var(--accent)" style={{ flexShrink: 0 }} />
            ) : (
              <FileText size={18} color="var(--accent)" style={{ flexShrink: 0 }} />
            )}
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 15,
                  fontWeight: 750,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {displayName}
              </div>
              {info && (
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {info.size > 0 ? formatBytes(info.size) : ''}
                  {info.isImage ? (showRawImage ? ' · 原图' : ' · 极速压缩预览') : ''}
                </div>
              )}
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ color: 'var(--text-muted)', padding: 4 }} aria-label="关闭预览">
            <X size={18} />
          </button>
        </div>

        {loading && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '36px 0', color: 'var(--text-secondary)', fontSize: 13 }}>
            <Loader2 size={18} className="spin" color="var(--accent)" />
            正在从电脑端读取文件...
          </div>
        )}

        {error && <div className="error-banner" style={{ marginBottom: 12 }}>{error}</div>}

        {info && !loading && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {info.isImage && imgSrc && (
              <div className="file-preview-img-box">
                <img src={imgSrc} alt={displayName} className="file-preview-img" />
              </div>
            )}

            {!info.isImage && info.textPreview !== undefined && (
              <pre className="file-preview-code">{info.textPreview}</pre>
            )}

            {!info.isImage && info.textPreview === undefined && (
              <div
                style={{
                  padding: '18px 14px',
                  borderRadius: 14,
                  background: 'var(--bg-card-subtle)',
                  border: '1px solid var(--border-card)',
                  fontSize: 13,
                  color: 'var(--text-secondary)',
                  lineHeight: 1.55,
                }}
              >
                <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>
                  {displayName.toLowerCase().endsWith('.apk') ? 'Android 安装包 (.apk)' : '二进制/大文件'}
                </div>
                <div style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)', wordBreak: 'break-all', opacity: 0.85 }}>
                  {info.path}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {info.isImage && !showRawImage && info.downloadUrl !== info.previewUrl && (
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ flex: 1, minWidth: 120 }}
                  onClick={() => setShowRawImage(true)}
                >
                  <ExternalLink size={15} />
                  加载原图
                </button>
              )}

              {info.textPreview !== undefined && (
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ flex: 1, minWidth: 120 }}
                  onClick={() => void handleCopyText()}
                >
                  {copied ? <Check size={15} color="var(--emerald)" /> : <Copy size={15} />}
                  {copied ? '已复制' : '复制内容'}
                </button>
              )}

              {downloadHref && (
                <button
                  type="button"
                  className="primary-btn"
                  style={{ flex: 1, minWidth: 130, height: 42, fontSize: 14 }}
                  onClick={triggerDownload}
                >
                  <Download size={15} />
                  {displayName.toLowerCase().endsWith('.apk') ? '下载安装 APK' : '下载到手机'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
