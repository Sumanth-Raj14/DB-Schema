import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Sparkles, X, Copy, RefreshCw, Loader2 } from 'lucide-react';
import { api } from '../utils/api';
import { loadAiConfig, AI_PROVIDERS } from '../utils/aiProvider';
import { buildQueryExplainMessages } from '../utils/aiSql';
import styles from './AiExplainModal.module.css';

/**
 * AiExplainModal — explains a given SQL query in plain English via the app's AI proxy.
 * Reuses the shared provider config (loadAiConfig) and the query-explain prompt builder,
 * and mirrors AskAiPanel's api.aiChat call + reply extraction (res.content || res.text).
 *
 * Props:
 *   sql      {string}      The SQL to explain.
 *   engine   {string}      Connection engine (e.g. 'postgresql') → dialect label in the prompt.
 *   onClose  {() => void}  Close the modal (also bound to Esc + backdrop click).
 */
export default function AiExplainModal({ sql, engine, onClose }) {
  const { provider, apiKey, model } = loadAiConfig();
  const trimmedSql = String(sql || '').trim();
  const empty = !trimmedSql;

  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);

  const reqRef = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const explain = useCallback(async () => {
    if (!apiKey || empty) return;
    const rid = ++reqRef.current;
    setLoading(true); setError(null); setText('');
    try {
      const res = await api.aiChat({ provider, apiKey, model, ...buildQueryExplainMessages({ sql: trimmedSql, engine }) });
      if (!mounted.current || rid !== reqRef.current) return;
      const reply = (res && (res.content || res.text)) || '';
      if (reply.trim()) setText(reply.trim());
      else setError('No explanation returned. Try again.');
    } catch (e) {
      if (mounted.current && rid === reqRef.current) setError(e.message);
    } finally {
      if (mounted.current && rid === reqRef.current) setLoading(false);
    }
  }, [provider, apiKey, model, trimmedSql, engine, empty]);

  // Auto-run on open when we have a key and something to explain.
  useEffect(() => { explain(); }, [explain]);

  // Esc closes.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copy = () => {
    navigator.clipboard?.writeText(text).then(
      () => { setCopied(true); setTimeout(() => { if (mounted.current) setCopied(false); }, 1500); },
      () => {},
    );
  };

  const providerLabel = AI_PROVIDERS[provider]?.label || provider;

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} role="dialog" aria-label="Explain SQL query">
        <div className={styles.header}>
          <Sparkles size={15} className={styles.icon} />
          <span className={styles.title}>Explain query</span>
          <div className={styles.spacer} />
          {apiKey && !empty && (
            <>
              <button className={`btn ${styles.tool}`} onClick={copy} disabled={!text || loading} title="Copy explanation">
                <Copy size={13} /> {copied ? 'Copied' : 'Copy'}
              </button>
              <button className={`btn ${styles.tool}`} onClick={explain} disabled={loading} title="Regenerate">
                <RefreshCw size={13} className={loading ? styles.spin : ''} /> Regenerate
              </button>
            </>
          )}
          <button className={styles.iconBtn} onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>

        <div className={styles.body}>
          {empty ? (
            <div className={styles.center}>Nothing to explain.</div>
          ) : !apiKey ? (
            <div className={styles.setup}>
              <Sparkles size={22} className={styles.setupIcon} />
              <div className={styles.setupTitle}>Connect an AI provider to get plain-English explanations.</div>
              <div className={styles.setupSub}>
                Open the Assistant (top-right) and add your API key for {providerLabel}.
              </div>
            </div>
          ) : (
            <>
              <pre className={styles.sql}>{trimmedSql}</pre>
              {loading ? (
                <div className={styles.center}><Loader2 size={18} className={styles.spin} /> Explaining…</div>
              ) : error ? (
                <div className={styles.error}>{error}</div>
              ) : text ? (
                <div className={styles.explanation}>{renderMarkdown(text)}</div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Minimal, XSS-safe markdown → React (headings, bold, inline-code, bullets).
 * Renders as React children only — never dangerouslySetInnerHTML.
 */
function renderMarkdown(md) {
  const lines = String(md).split('\n');
  const out = [];
  let list = null; // accumulating <li> children

  const flushList = () => {
    if (list) { out.push(<ul key={`ul-${out.length}`}>{list}</ul>); list = null; }
  };

  lines.forEach((raw, i) => {
    const line = raw.replace(/\s+$/, '');
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (bullet) {
      (list ||= []).push(<li key={`li-${i}`}>{renderInline(bullet[1])}</li>);
      return;
    }
    flushList();
    if (heading) {
      const level = heading[1].length;
      const Tag = `h${Math.min(level + 2, 6)}`; // h1→h3 … keep modal headings small
      out.push(<Tag key={`h-${i}`}>{renderInline(heading[2])}</Tag>);
    } else if (line.trim()) {
      out.push(<p key={`p-${i}`}>{renderInline(line)}</p>);
    }
  });
  flushList();
  return out;
}

/** Inline markdown: **bold** and `code`. Returns an array of strings/elements. */
function renderInline(text) {
  const parts = [];
  const re = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
  let last = 0;
  let m;
  let k = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[2] != null) parts.push(<strong key={`b-${k++}`}>{m[2]}</strong>);
    else parts.push(<code key={`c-${k++}`}>{m[3]}</code>);
    last = re.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
