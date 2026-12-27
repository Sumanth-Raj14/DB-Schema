import React, { useState, useCallback } from 'react';
import { Bot, Sparkles, Play, Copy, Loader2, Settings, AlertTriangle, CornerDownLeft, Code2, BookOpen } from 'lucide-react';
import { api } from '../utils/api';
import { loadAiConfig } from '../utils/aiProvider';
import { buildSqlMessages, buildExplainMessages, extractSql, isReadOnlySql } from '../utils/aiSql';
import Diagnostics from './Diagnostics';
import styles from './AskAiPanel.module.css';

/**
 * AskAiPanel — natural-language → SQL over the live connected database.
 * Sends the introspected schema as context to the AI proxy, extracts a runnable
 * query, and lets the user run it (read-only) against the active connection.
 *
 * Props: model (RelationalSchema), connection (active), schemaName, toast, onConfigureAi()
 */
export default function AskAiPanel({ model, connection, schemaName, toast, onConfigureAi }) {
  const [mode, setMode] = useState('sql'); // 'sql' | 'explain'
  const [question, setQuestion] = useState('');
  const [sql, setSql] = useState('');
  const [explain, setExplain] = useState('');
  const [explanation, setExplanation] = useState('');
  const [thinking, setThinking] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);   // { fields, rows }
  const [error, setError] = useState(null);
  const [runDiag, setRunDiag] = useState(null);  // classified diagnostics from a failed Run

  const cfg = loadAiConfig();
  const configured = !!cfg.apiKey;

  const ask = useCallback(async () => {
    const q = question.trim();
    if (mode === 'sql' && !q) return;
    if (!configured) { onConfigureAi?.(); toast?.('Add an AI provider key first', 'warn'); return; }
    setThinking(true); setError(null); setResult(null); setSql(''); setExplain(''); setExplanation('');
    try {
      const payload = mode === 'explain'
        ? buildExplainMessages({ model, schema: schemaName })
        : buildSqlMessages({ question: q, model, schema: schemaName, engine: connection?.type });
      const res = await api.aiChat({ provider: cfg.provider, apiKey: cfg.apiKey, model: cfg.model, ...payload });
      const reply = res.content || res.text || '';
      if (mode === 'explain') {
        setExplanation(reply.trim());
        if (!reply.trim()) setError('No explanation returned. Try again.');
        return;
      }
      const extracted = extractSql(reply);
      setSql(extracted);
      const after = reply.split(/```/).pop().trim();
      if (extracted && after && after !== reply.trim()) setExplain(after.slice(0, 240));
      if (!extracted) setError('The assistant did not return a SQL statement. Try rephrasing.');
    } catch (e) {
      setError(e.message);
    } finally {
      setThinking(false);
    }
  }, [question, mode, configured, model, schemaName, connection, cfg, toast, onConfigureAi]);

  const run = useCallback(async () => {
    if (!sql || !connection) return;
    if (!isReadOnlySql(sql)) { toast?.('Only read-only queries can be run from here', 'warn'); return; }
    setRunning(true); setError(null); setRunDiag(null); setResult(null);
    try {
      const res = await api.executeQuery(connection.id, sql);
      if (res.success) setResult({ fields: res.fields || [], rows: res.rows || [] });
      else { setError(res.error || 'Query failed'); setRunDiag(res.diagnostics || null); }
    } catch (e) {
      setError(e.message);
    } finally {
      setRunning(false);
    }
  }, [sql, connection, toast]);

  const copy = () => {
    navigator.clipboard?.writeText(sql).then(() => toast?.('SQL copied', 'success'), () => toast?.('Clipboard unavailable', 'error'));
  };

  const onKeyDown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); ask(); } };

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <Bot size={15} className={styles.headerIcon} />
        <span className={styles.headerTitle}>Ask AI</span>
        <div className={styles.modeToggle}>
          <button className={`${styles.modeBtn} ${mode === 'sql' ? styles.modeOn : ''}`} onClick={() => setMode('sql')} title="Generate SQL"><Code2 size={12} /> SQL</button>
          <button className={`${styles.modeBtn} ${mode === 'explain' ? styles.modeOn : ''}`} onClick={() => setMode('explain')} title="Explain the schema"><BookOpen size={12} /> Explain</button>
        </div>
        <button className={styles.iconBtn} onClick={onConfigureAi} title="AI settings"><Settings size={14} /></button>
      </div>

      {!configured && (
        <div className={styles.notice}>
          <AlertTriangle size={13} /> No AI key configured.
          <button className={styles.link} onClick={onConfigureAi}>Set one up</button>
        </div>
      )}

      <div className={styles.askBox}>
        {mode === 'sql' && (
          <textarea
            className={styles.input}
            placeholder={'Ask in plain English…\ne.g. "top 5 customers by total order value"'}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={onKeyDown}
            rows={3}
          />
        )}
        <button className={styles.askBtn} onClick={ask} disabled={thinking || (mode === 'sql' && !question.trim())}>
          {thinking ? <Loader2 size={14} className={styles.spin} /> : <Sparkles size={14} />}
          {thinking ? 'Thinking…' : mode === 'explain' ? 'Explain this schema' : 'Generate SQL'}
          {mode === 'sql' && <span className={styles.kbd}><CornerDownLeft size={11} /> Ctrl</span>}
        </button>
      </div>

      {explanation && (
        <div className={styles.explanation}>{explanation}</div>
      )}

      {runDiag
        ? <div className={styles.diagWrap}><Diagnostics diagnostics={runDiag} /></div>
        : error && <div className={styles.error}><AlertTriangle size={13} /> {error}</div>}

      {sql && (
        <div className={styles.sqlBlock}>
          <div className={styles.sqlToolbar}>
            <span className={styles.sqlLabel}>Generated SQL</span>
            <button className={styles.iconBtn} onClick={copy} title="Copy"><Copy size={13} /></button>
            <button className={styles.runBtn} onClick={run} disabled={running} title="Run (read-only)">
              {running ? <Loader2 size={13} className={styles.spin} /> : <Play size={13} />} Run
            </button>
          </div>
          <pre className={styles.sql}>{sql}</pre>
          {explain && <div className={styles.explain}>{explain}</div>}
        </div>
      )}

      {result && (
        <div className={styles.results}>
          <div className={styles.resultMeta}>{result.rows.length} row{result.rows.length !== 1 ? 's' : ''}</div>
          {result.rows.length > 0 && (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>{result.fields.map((f) => <th key={f}>{f}</th>)}</tr>
                </thead>
                <tbody>
                  {result.rows.slice(0, 200).map((row, i) => (
                    <tr key={i}>{result.fields.map((f) => <td key={f}>{fmt(row[f])}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function fmt(v) {
  if (v == null) return '∅';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
