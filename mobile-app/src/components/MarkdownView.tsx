import React, { useState } from 'react';
import { Check, Copy, FileText } from 'lucide-react';

interface CodeBlockProps {
  lang: string;
  code: string;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            color: copied ? '#5CE7B6' : '#aeb6d0',
            fontSize: 11,
          }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre>{code}</pre>
    </div>
  );
};

function renderInline(text: string, onFileClick?: (filePath: string, label: string) => void): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  // Match inline code, markdown links [label](url), bold **...**, italic *...*
  const pattern = /(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      tokens.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (m) {
        const label = m[1];
        const href = m[2].trim();
        if (/^https?:\/\//i.test(href)) {
          tokens.push(
            <a key={key++} href={href} target="_blank" rel="noreferrer">
              {label}
            </a>,
          );
        } else {
          const decodedPath = (() => {
            try {
              return decodeURIComponent(href.replace(/^file:\/\/\/?/i, ''));
            } catch {
              return href.replace(/^file:\/\/\/?/i, '');
            }
          })();
          if (onFileClick) {
            tokens.push(
              <button
                key={key++}
                type="button"
                className="md-file-chip clickable"
                title={decodedPath}
                onClick={() => onFileClick(href, label)}
              >
                <FileText size={11} />
                {label}
              </button>,
            );
          } else {
            tokens.push(
              <span key={key++} className="md-file-chip" title={decodedPath}>
                <FileText size={11} />
                {label}
              </span>,
            );
          }
        }
      } else {
        tokens.push(token);
      }
    } else if (token.startsWith('**')) {
      tokens.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      tokens.push(
        <em key={key++} style={{ color: 'var(--text-secondary)' }}>
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

export const MarkdownView: React.FC<{
  content: string;
  onFileClick?: (filePath: string, label: string) => void;
}> = ({ content, onFileClick }) => {
  const segments: Array<{ type: 'text' | 'code'; lang?: string; body: string }> = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = fenceRegex.exec(content)) !== null) {
    if (m.index > last) {
      segments.push({ type: 'text', body: content.slice(last, m.index) });
    }
    segments.push({ type: 'code', lang: m[1] || 'text', body: m[2].replace(/\n$/, '') });
    last = fenceRegex.lastIndex;
  }
  if (last < content.length) {
    segments.push({ type: 'text', body: content.slice(last) });
  }

  return (
    <div className="md-body">
      {segments.map((seg, i) => {
        if (seg.type === 'code') {
          return <CodeBlock key={i} lang={seg.lang || 'code'} code={seg.body} />;
        }
        const lines = seg.body.split('\n');
        return (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {lines.map((line, j) => {
              const trimmed = line.trim();
              if (!trimmed) return null;
              if (/^-{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed)) {
                return <hr key={j} className="md-hr" />;
              }
              if (trimmed.startsWith('### ')) {
                return (
                  <div key={j} style={{ fontWeight: 750, fontSize: 14.5, marginTop: 4 }}>
                    {renderInline(trimmed.slice(4), onFileClick)}
                  </div>
                );
              }
              if (trimmed.startsWith('## ')) {
                return (
                  <div key={j} style={{ fontWeight: 800, fontSize: 15.5, marginTop: 6 }}>
                    {renderInline(trimmed.slice(3), onFileClick)}
                  </div>
                );
              }
              if (trimmed.startsWith('# ')) {
                return (
                  <div key={j} style={{ fontWeight: 800, fontSize: 16.5, marginTop: 6 }}>
                    {renderInline(trimmed.slice(2), onFileClick)}
                  </div>
                );
              }
              if (/^[-*•]\s+/.test(trimmed)) {
                return (
                  <div key={j} style={{ paddingLeft: 14, position: 'relative' }}>
                    <span style={{ position: 'absolute', left: 3, color: 'var(--accent)' }}>•</span>
                    {renderInline(trimmed.replace(/^[-*•]\s+/, ''), onFileClick)}
                  </div>
                );
              }
              const ol = trimmed.match(/^(\d+)\.\s+([\s\S]+)$/);
              if (ol) {
                return (
                  <div key={j} style={{ paddingLeft: 20, position: 'relative' }}>
                    <span
                      style={{
                        position: 'absolute',
                        left: 0,
                        color: 'var(--accent-text)',
                        fontWeight: 700,
                        fontSize: 13,
                      }}
                    >
                      {ol[1]}.
                    </span>
                    {renderInline(ol[2], onFileClick)}
                  </div>
                );
              }
              return <p key={j}>{renderInline(line, onFileClick)}</p>;
            })}
          </div>
        );
      })}
    </div>
  );
};
