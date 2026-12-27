import React, { useMemo, useState } from 'react';
import { Check, Copy, MessageSquare, X } from 'lucide-react';
import { useSchema } from '../contexts/SchemaContext';
import { ENGINE_LABELS } from '../utils/engines';
import styles from './EditTableModal.module.css';

/**
 * FeedbackModal — compose a bug report that is actually useful.
 *
 * This does NOT send anything anywhere. A tool that silently posts your
 * connection details to a vendor is not something to build by default, and
 * there is no endpoint here to post to. What makes a report useful is the
 * context the reporter never thinks to include — version, platform, which
 * engine, whether the server is in read-only mode — so this gathers that and
 * hands it over to paste wherever the user actually reports things.
 */
export default function FeedbackModal({ close }) {
  const { activeConnection, toast } = useSchema();
  const [what, setWhat] = useState('');
  const [expected, setExpected] = useState('');
  const [copied, setCopied] = useState(false);

  const context = useMemo(() => {
    const engine = activeConnection?.type;
    const lines = [
      `App:      ${typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev build'}`,
      `Platform: ${typeof navigator === 'undefined' ? 'unknown' : navigator.platform || navigator.userAgent}`,
      `Engine:   ${engine ? `${ENGINE_LABELS[engine] || engine} (${engine})` : 'no connection open'}`,
    ];
    return lines.join('\n');
  }, [activeConnection]);

  const report = useMemo(() => [
    '## What happened',
    what.trim() || '(describe what you did and what the tool did)',
    '',
    '## What you expected',
    expected.trim() || '(describe what you expected instead)',
    '',
    '## Context',
    '```',
    context,
    '```',
  ].join('\n'), [what, expected, context]);

  const copy = () => {
    navigator.clipboard?.writeText(report).then(
      () => { setCopied(true); toast?.('Report copied', 'success'); },
      () => toast?.('Clipboard unavailable — select the text and copy it', 'error'),
    );
  };

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={styles.modal} style={{ width: 620 }}>
        <div className={styles.header}>
          <span className={styles.title}>
            <MessageSquare size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} /> Report a problem
          </span>
          <button type="button" className={styles.closeBtn} onClick={close} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
            Nothing is sent from here. This builds a report with the details that are easy to
            forget, for you to paste wherever you track issues.
          </p>

          <label className={styles.formField} style={{ display: 'block', marginBottom: 10 }}>
            <span className={styles.formLabel}>What happened</span>
            <textarea
              className={styles.formInput}
              rows={3}
              style={{ width: '100%', resize: 'vertical' }}
              value={what}
              onChange={(e) => setWhat(e.target.value)}
              aria-label="What happened"
            />
          </label>

          <label className={styles.formField} style={{ display: 'block', marginBottom: 10 }}>
            <span className={styles.formLabel}>What you expected</span>
            <textarea
              className={styles.formInput}
              rows={3}
              style={{ width: '100%', resize: 'vertical' }}
              value={expected}
              onChange={(e) => setExpected(e.target.value)}
              aria-label="What you expected"
            />
          </label>

          <span className={styles.formLabel}>The report</span>
          <pre
            style={{
              maxHeight: 220, overflow: 'auto', fontSize: 11, lineHeight: 1.5,
              background: 'var(--bg-main)', padding: 10, borderRadius: 4, margin: '4px 0 12px',
              whiteSpace: 'pre-wrap',
            }}
          >
            {report}
          </pre>

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" onClick={close}>Close</button>
            <button type="button" className="btn btn-primary" onClick={copy}>
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy report'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
