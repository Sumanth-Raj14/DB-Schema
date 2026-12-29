import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ArrowRight, Copy, Languages, Loader2, Plus, Sparkles, X } from 'lucide-react';
import { api } from '../utils/api';
import { loadAiConfig } from '../utils/aiProvider';
import { buildTranslateMessages, readTranslation } from '../utils/aiSql';
import { CATALOG, CATALOG_BY_TYPE } from '../utils/engineCatalog';
import { formatSql } from '../utils/sqlFormat';
import { canTranslate, dialectOf } from '../utils/translateDialects';
import base from './AiExplainModal.module.css';
import styles from './TranslateModal.module.css';

const LAST = 'translateTo';
const GROUPS = Object.entries(Object.groupBy(CATALOG, (e) => e.group));
const label = (type) => CATALOG_BY_TYPE[type]?.label ?? type;

/** The tables a query names, so their column types can help. */
const named = (tables, sql) => (tables || []).filter((t) => t?.name && new RegExp(`(^|[^\\w])${t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w])`, 'i').test(sql));

/**
 * TranslateModal — the query in the editor, written for another engine.
 *
 * The server's translator does it at once and reports what has no equivalent.
 * The AI assistant is for the languages it does not know and for what it
 * cannot do, and is asked only when the button is pressed. Nothing is ever run from here.
 */
export default function TranslateModal({ sql, engine, tables, onClose, onOpen }) {
  const start = CATALOG_BY_TYPE[engine] ? engine : 'postgresql';
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(() => {
    let last = null;
    try { last = localStorage.getItem(LAST); } catch { /* no storage */ }
    return CATALOG_BY_TYPE[last] && last !== start ? last : start === 'postgresql' ? 'mysql' : 'postgresql';
  });
  const [answer, setAnswer] = useState(null);   // { for, sql, notes, level, error }
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState(false);

  const text = String(sql || '').trim();
  const pair = `${from}>${to}`;
  const [a, b] = [dialectOf(from), dialectOf(to)];
  const byAi = !canTranslate(a, b), isSql = !!b?.dialect;
  const used = useMemo(() => (from === engine ? named(tables, text) : []), [tables, text, from, engine]);
  const now = useRef(pair);
  useEffect(() => { now.current = pair; }, [pair]);

  useEffect(() => {
    if (byAi || !text) return undefined;
    let gone = false;
    const columns = used.flatMap((t) => (t.columns || []).map((c) => [String(c.name), String((c.rawType === 'objectid' ? c.rawType : c.type) ?? ''), String(t.name), ...(c.isPk || c.nullable === false ? ['required'] : [])]));
    api.translateQuery({ sql: text, from, to, columns })
      .then((r) => { if (!gone) setAnswer({ for: pair, sql: isSql && r.level !== 'same' && r.sql?.length > 80 ? formatSql(r.sql) : r.sql, notes: r.notes || [], hints: r.hints || [], level: r.level, error: r.success ? null : r.error }); })
      .catch((e) => { if (!gone) setAnswer({ for: pair, notes: [], error: e.message }); });
    return () => { gone = true; };
  }, [byAi, isSql, text, from, to, pair, used]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const { provider, apiKey, model } = loadAiConfig();
  const askAi = async () => {
    setAsking(true); setAnswer(null);
    try {
      const schemaText = used.map((t) => `${t.name} (${(t.columns || []).map((c) => `${c.name} ${c.type}`).join(', ')})`).join('\n');
      const r = await api.aiChat({ provider, apiKey, model, ...buildTranslateMessages({ sql: text, from: { label: label(from), form: a?.form }, to: { label: label(to), form: b?.form }, schemaText }) });
      if (now.current !== pair) return;
      const got = readTranslation(r?.text);
      setAnswer({ for: pair, ...got, level: 'ai', error: got.sql ? null : 'The assistant did not return a query. Try again.' });
    } catch (e) {
      if (now.current === pair) setAnswer({ for: pair, notes: [], error: e.message });
    } finally { setAsking(false); }
  };

  const pick = (set) => (e) => set(e.target.value);
  const pickTo = (e) => { setTo(e.target.value); try { localStorage.setItem(LAST, e.target.value); } catch { /* no storage */ } };
  const shown = answer?.for === pair ? answer : null;
  const copy = () => navigator.clipboard?.writeText(shown.sql).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {});
  const untested = [from, to].filter((t) => !dialectOf(t)?.ran).map(label).join(', ');
  // Offered wherever the translator failed, was not sure, or left things as they were.
  const unsure = shown && shown.level !== 'ai' && from !== to && (shown.error || shown.notes.length > 0 || ['same', 'syntax'].includes(shown.level));
  const aiButton = (
    <button type="button" className="btn" onClick={askAi} disabled={!apiKey || asking} title={apiKey ? undefined : 'Open the Assistant (top-right) and add your API key first.'}>
      <Sparkles size={13} /> Translate with AI
    </button>
  );
  const engines = GROUPS.map(([group, list]) => (
    <optgroup key={group} label={group}>{list.map((e) => <option key={e.type} value={e.type}>{e.label}</option>)}</optgroup>
  ));

  return (
    <div className={base.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`${base.modal} ${styles.wide}`} role="dialog" aria-label="Translate query">
        <div className={base.header}>
          <Languages size={15} className={base.icon} />
          <span className={base.title}>Translate query</span>
          <div className={base.spacer} />
          <button type="button" className={`btn ${base.tool}`} onClick={copy} disabled={!shown?.sql} title="Copy the translated query">
            <Copy size={13} /> {copied ? 'Copied' : 'Copy'}
          </button>
          <button type="button" className={`btn ${base.tool}`} onClick={() => { onOpen(shown.sql); onClose(); }} disabled={!shown?.sql} title="Put the translated query in a new editor tab. It is not run.">
            <Plus size={13} /> Open in new tab
          </button>
          <button type="button" className={base.iconBtn} onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
        </div>

        <div className={styles.engines}>
          <label className={styles.side}>Written for <select value={from} onChange={pick(setFrom)}>{engines}</select></label>
          <ArrowRight size={14} className={styles.arrow} />
          <label className={styles.side}>Translate to <select value={to} onChange={pickTo}>{engines}</select></label>
        </div>

        <div className={base.body}>
          <div className={styles.panes}>
            <pre className={base.sql}>{text}</pre>
            {shown?.sql ? <pre className={base.sql} data-testid="translated">{shown.sql}</pre>
              : shown?.error ? <div className={styles.failed}><div className={base.error}>{shown.error}</div>{from !== to && aiButton}</div>
                : byAi && !asking ? (
                  <div className={base.setup}>
                    <Sparkles size={20} className={base.setupIcon} />
                    <div className={base.setupTitle}>One of these does not use SQL, so the AI assistant has to translate.</div>
                    {aiButton}
                    {!apiKey && <div className={base.setupSub}>Open the Assistant (top-right) and add your API key first.</div>}
                  </div>
                ) : <div className={base.center}><Loader2 size={18} className={base.spin} /> Translating…</div>}
          </div>

          {shown?.notes?.length > 0 && (
            <div className={styles.notes}>
              <div className={styles.notesTitle}>Check these before you run it</div>
              <ul>{shown.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </div>
          )}
          {shown?.hints?.length > 0 && (
            <div className={styles.hints}>
              <div className={styles.notesTitle}>Good to know</div>
              <ul>{shown.hints.map((n) => <li key={n}>{n}</li>)}</ul>
            </div>
          )}
          {shown?.sql && (
            <div className={styles.hint}>
              {shown.level === 'same' && <p>Both are treated as the same SQL, so the query is unchanged. Anything only one of them has is not translated.</p>}
              {shown.level === 'ran' && <p>Tested with sample queries, not with this one. Read the result before you run it.</p>}
              {shown.level === 'rules' && <p>{`Not tested on a real server: ${untested}. Read the result before you run it.`}</p>}
              {shown.level === 'syntax' && <p>For this pair only the grammar is translated. Check every function and date yourself.</p>}
              {shown.level === 'ai' && <p>Written by AI. Read the result before you run it.</p>}
              <p>MySQL and SQL Server ignore upper and lower case when they compare text, and Oracle treats empty text as NULL. A translated query can find other rows because of that.</p>
              {unsure && aiButton}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
