import React, { useState, useRef, useEffect } from 'react';
import { useSchema } from '../contexts/SchemaContext';
import { api, auth } from '../utils/api';
import { dialog } from '../utils/dialog';
import { SCHEMA_GEN_SYSTEM, buildSchemaGenMessages, parseSchemaResponse } from '../utils/aiSchema';
import { generateDocs } from '../utils/exportUtils';
import styles from './Modals.module.css';
import {
  Bot, X, Send, Sparkles, Lightbulb, Code, Database,
  Plus, Trash2, ArrowRight, HelpCircle, Loader2, Settings
} from 'lucide-react';

// Multi-provider AI config. Keys/models are stored per provider in localStorage.
const AI_PROVIDER_LS = 'bbf_ai_provider';
const aiKeyLS = (p) => `bbf_ai_key_${p}`;
const aiModelLS = (p) => `bbf_ai_model_${p}`;
const AI_PROVIDERS = {
  anthropic:  { label: 'Anthropic (Claude)', placeholder: 'sk-ant-...', models: ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5'] },
  openai:     { label: 'OpenAI (ChatGPT)',   placeholder: 'sk-...',     models: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'] },
  gemini:     { label: 'Google Gemini',      placeholder: 'AIza...',    models: ['gemini-1.5-pro', 'gemini-1.5-flash', 'gemini-2.0-flash'] },
  openrouter: { label: 'OpenRouter',         placeholder: 'sk-or-...',  models: ['openai/gpt-4o', 'anthropic/claude-3.5-sonnet', 'google/gemini-pro-1.5', 'meta-llama/llama-3.1-70b-instruct'] },
};

// Build a system prompt that grounds the model in the user's live schema.
function buildSystemPrompt(measurements, rows) {
  const summary = (measurements || []).map(m => {
    const mRows = (rows || []).filter(r => r.sub === m.id);
    const fields = mRows.map(r => `${r.key}:${r.dtype}/${r.itype}${r.pk ? ' PK' : ''}${r.tag ? ' TAG' : ''}`).join(', ');
    return `- ${m.label} (id: ${m.id}, ${m.regStart}-${m.regEnd}): ${mRows.length} fields [${fields}]`;
  }).join('\n');

  return `You are the AI assistant inside the BBF Database Workbench — a universal database tool (multi-engine SQL, live ERD, schema design, docs, and learning) that also includes a PLC (Programmable Logic Controller) / InfluxDB register-model editor, which is the schema shown below.

PLC data types: u16, i16, u32, i32, f32, bit0-bit15, lobyte, hibyte. InfluxDB types: integer, float. Width is 1W or 2W. Fields can be PK (primary key), TAG (indexed), NN (not null), UQ (unique), AI (auto-increment).

The user's current schema:
${summary || '(empty — no measurements yet)'}

Help with schema design, data-type choices, normalization, InfluxDB/PLC register mapping, SQL, and exports. Be concise and practical. Use markdown. When suggesting fields, give concrete data types and register addresses.`;
}

/* ================================================================ */
/*  AI Assistant Modal                                             */
/* ================================================================ */

export function AIAssistantModal({ close, measurements, rows, setRows, setMeasurements, toast }) {
  const [messages, setMessages] = useState([
    { role: 'assistant', content: "Hi! I'm the workbench's AI assistant. I can help you:\n\n• **Design** new tables and fields\n• **Explain** data types and constraints\n• **Suggest** optimizations for your schema\n• **Import** SQL to create schema\n• **Generate** test data patterns\n• **Answer** questions about any database — plus InfluxDB/PLC register mapping\n\nWhat would you like to do?" }
  ]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef(null);

  const readLS = (k, d = '') => { try { return localStorage.getItem(k) || d; } catch { return d; } };
  const [provider, setProvider] = useState(() => (AI_PROVIDERS[readLS(AI_PROVIDER_LS)] ? readLS(AI_PROVIDER_LS) : 'anthropic'));
  const [apiKey, setApiKey] = useState(() => readLS(aiKeyLS(readLS(AI_PROVIDER_LS, 'anthropic'))));
  const [model, setModel] = useState(() => {
    const p = AI_PROVIDERS[readLS(AI_PROVIDER_LS)] ? readLS(AI_PROVIDER_LS) : 'anthropic';
    return readLS(aiModelLS(p)) || AI_PROVIDERS[p].models[0];
  });
  const [showSettings, setShowSettings] = useState(() => !readLS(aiKeyLS(readLS(AI_PROVIDER_LS, 'anthropic'))));

  // Switching provider loads that provider's saved key + model.
  const changeProvider = (p) => {
    setProvider(p);
    setApiKey(readLS(aiKeyLS(p)));
    setModel(readLS(aiModelLS(p)) || AI_PROVIDERS[p].models[0]);
  };

  const saveSettings = () => {
    try {
      localStorage.setItem(AI_PROVIDER_LS, provider);
      localStorage.setItem(aiKeyLS(provider), apiKey.trim());
      localStorage.setItem(aiModelLS(provider), model);
    } catch { /* ignore */ }
    setShowSettings(false);
    if (apiKey.trim()) toast(`${AI_PROVIDERS[provider].label} settings saved`, 'success');
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  React.useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const quickActions = [
    { label: 'Explain data types', prompt: 'Explain the different PLC data types (u16, i16, f32, bit, etc.) and when to use each' },
    { label: 'Add new table', prompt: 'Help me add a new measurement table for temperature sensors' },
    { label: 'Optimize schema', prompt: 'Analyze my schema and suggest optimizations' },
    { label: 'Import SQL', prompt: 'Help me import CREATE TABLE statements to create fields' },
  ];

  const handleQuickAction = (prompt) => {
    setInput(prompt);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    if (!apiKey.trim()) {
      setShowSettings(true);
      toast('Add an AI provider API key to chat', 'warn');
      return;
    }

    const userMessage = input.trim();
    setInput('');
    const nextMessages = [...messages, { role: 'user', content: userMessage }];
    setMessages(nextMessages);
    setIsLoading(true);

    try {
      // Send the conversation (minus the initial greeting) to the real model.
      const apiMessages = nextMessages
        .filter((m, i) => !(i === 0 && m.role === 'assistant'))
        .map(m => ({ role: m.role, content: m.content }));

      const res = await api.aiChat({
        provider,
        apiKey: apiKey.trim(),
        model,
        system: buildSystemPrompt(measurements, rows),
        messages: apiMessages,
      });

      setMessages(prev => [...prev, { role: 'assistant', content: res.text || '(empty response)' }]);
    } catch (err) {
      setMessages(prev => [...prev, { role: 'assistant', content: `${err.message}` }]);
    } finally {
      setIsLoading(false);
    }
  };

  // Natural-language → schema: ask the model for strict JSON, parse it, and merge the
  // new tables into the model (skipping ids that already exist).
  const generateSchema = async () => {
    if (!input.trim() || isLoading) return;
    if (!apiKey.trim()) { setShowSettings(true); toast('Add an AI provider API key to generate schema', 'warn'); return; }
    const desc = input.trim();
    setInput('');
    setMessages(prev => [...prev, { role: 'user', content: `Generate schema: ${desc}` }]);
    setIsLoading(true);
    try {
      const res = await api.aiChat({ provider, apiKey: apiKey.trim(), model, system: SCHEMA_GEN_SYSTEM, messages: buildSchemaGenMessages(desc) });
      const { measurements: gm, rows: gr } = parseSchemaResponse(res.text || '');
      const existing = new Set(measurements.map(m => m.id));
      const addM = gm.filter(m => !existing.has(m.id));
      const addIds = new Set(addM.map(m => m.id));
      const addR = gr.filter(r => addIds.has(r.sub));
      if (addM.length === 0) {
        const note = 'All generated tables already exist in your model.';
        setMessages(prev => [...prev, { role: 'assistant', content: note }]);
      } else {
        setMeasurements(prev => [...prev, ...addM]);
        setRows(prev => [...prev, ...addR]);
        const note = `Generated and added **${addM.length} tables** (${addR.length} columns): ${addM.map(m => m.id).join(', ')}.`;
        setMessages(prev => [...prev, { role: 'assistant', content: note }]);
        toast(`Added ${addM.length} tables`, 'success');
      }
    } catch (err) {
      const note = `Schema generation failed: ${err.message}`;
      setMessages(prev => [...prev, { role: 'assistant', content: note }]);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className={styles.modal} style={{ maxWidth: 700, width: '90%' }} {...dialog} aria-label="AI Schema Assistant" data-busy={isLoading || undefined}>
      <div className={styles.modalHeader}>
        <div className={styles.row}>
          <div style={{
            background: 'linear-gradient(135deg, var(--accent-primary), var(--brand-orange))',
            borderRadius: 8, padding: 6
          }}>
            <Bot size={20} color="#fff" />
          </div>
          <div>
            <h2 className={styles.headerTitle}>AI Schema Assistant</h2>
            <span className={styles.hint}>
              {apiKey ? `Connected • ${model}` : 'Not configured'}
            </span>
          </div>
        </div>
        <div className={styles.headerActions}>
          <button className={styles.closeBtn} onClick={() => setShowSettings(s => !s)} title="AI settings"><Settings size={18} /></button>
          <button data-dialog-close className={styles.closeBtn} onClick={close} aria-label="Close"><X size={18} /></button>
        </div>
      </div>

      {showSettings && (
        <div className={styles.settingsPanel}>
          <label className={styles.fieldLabel}>AI provider</label>
          <select className={styles.select} value={provider} onChange={(e) => changeProvider(e.target.value)}>
            {Object.entries(AI_PROVIDERS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
          </select>

          <label className={styles.fieldLabel}>
            {AI_PROVIDERS[provider].label} API key (stored locally, per provider)
          </label>
          <input
            type="password"
            className={`${styles.input} mono`}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={AI_PROVIDERS[provider].placeholder}
          />
          <label className={styles.fieldLabel}>Model</label>
          <input
            list="ai-models"
            className={`${styles.input} mono`}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={AI_PROVIDERS[provider].models[0]}
          />
          <datalist id="ai-models">
            {AI_PROVIDERS[provider].models.map(m => <option key={m} value={m} />)}
          </datalist>
          <div className={styles.rowBetween}>
            <span className={styles.fine}>
              Keys are stored locally and only sent to your chosen provider via the local API.
            </span>
            <button className="btn btn-primary" onClick={saveSettings} style={{ flexShrink: 0 }}>Save</button>
          </div>
        </div>
      )}

      <div className={styles.quickBar}>
        {quickActions.map((action, i) => (
          <button key={i} className={styles.quickBtn} onClick={() => handleQuickAction(action.prompt)}>
            <Sparkles size={12} color="var(--accent-primary)" />
            {action.label}
          </button>
        ))}
      </div>

      <div style={{
        height: 350, overflowY: 'auto', padding: 16,
        background: 'var(--bg-main)'
      }}>
        {messages.map((msg, i) => (
          <div key={i} style={{
            display: 'flex', gap: 12, marginBottom: 16,
            flexDirection: msg.role === 'user' ? 'row-reverse' : 'row'
          }}>
            <div style={{
              width: 32, height: 32, borderRadius: '50%',
              background: msg.role === 'assistant'
                ? 'linear-gradient(135deg, var(--accent-primary), var(--brand-orange))'
                : 'var(--accent-blue)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              flexShrink: 0
            }}>
              {msg.role === 'assistant' ? <Bot size={16} color="#fff" /> : <span style={{color:'#fff',fontSize:14}}>Y</span>}
            </div>
            <div style={{
              background: msg.role === 'user' ? 'var(--bg-surface)' : 'var(--bg-panel)',
              borderRadius: 12, padding: 12, maxWidth: '80%',
              fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-wrap',
              border: msg.role === 'assistant' ? '1px solid var(--border-color)' : 'none'
            }}>
              {msg.content}
            </div>
          </div>
        ))}
        {isLoading && (
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{
              width: 32, height: 32, borderRadius: '50%',
              background: 'linear-gradient(135deg, var(--accent-primary), var(--brand-orange))',
              display: 'flex', alignItems: 'center', justifyContent: 'center'
            }}>
              <Bot size={16} color="#fff" />
            </div>
            <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
              <Loader2 size={14} style={{ animation: 'spin 1s linear infinite', display: 'inline' }} />
              {' '}Thinking...
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      <form onSubmit={handleSubmit} style={{
        padding: 16, borderTop: '1px solid var(--border-color)',
        display: 'flex', gap: 12
      }}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask anything about your schema..."
          style={{
            flex: 1, background: 'var(--bg-main)', border: '1px solid var(--border-color)',
            borderRadius: 8, padding: '10px 14px', color: 'var(--text-main)',
            fontSize: 13, outline: 'none'
          }}
        />
        <button
          type="button"
          onClick={generateSchema}
          disabled={!input.trim() || isLoading}
          title="Generate a schema from the description and add it to your model"
          style={{
            background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: 8,
            padding: '10px 12px', cursor: input.trim() && !isLoading ? 'pointer' : 'default',
            color: 'var(--text-main)', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
            display: 'flex', alignItems: 'center', gap: 6
          }}
        >
          <Sparkles size={14} color="var(--brand-orange)" /> Generate
        </button>
        <button
          type="submit"
          disabled={!input.trim() || isLoading}
          style={{
            background: input.trim() && !isLoading ? 'var(--accent-primary)' : 'var(--bg-surface)',
            border: 'none', borderRadius: 8, padding: '10px 16px',
            cursor: input.trim() && !isLoading ? 'pointer' : 'default',
            display: 'flex', alignItems: 'center', gap: 6
          }}
        >
          <Send size={14} color={input.trim() && !isLoading ? '#000' : 'var(--text-dim)'} />
        </button>
      </form>
    </div>
  );
}

/* ================================================================ */
/*  Collaboration Modal                                             */
/* ================================================================ */

export function CollaborationModal({ close, measurements, rows, config, toast }) {
  const [activeTab, setActiveTab] = useState('share');
  const { backendSync, setBackendSync, loadFromServer, restoreServerVersion } = useSchema();
  const [me, setMe] = useState(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [auditEntries, setAuditEntries] = useState(null);
  const [serverVersions, setServerVersions] = useState(null);

  const loadVersions = () => {
    api.listSchemaVersions('default').then(r => setServerVersions(r.versions || [])).catch(() => setServerVersions([]));
  };
  const restore = async (id) => {
    try {
      const ok = await restoreServerVersion(id);
      toast(ok ? `Restored version #${id}` : 'Could not restore version', ok ? 'success' : 'error');
    } catch { toast('Restore failed', 'error'); }
  };

  useEffect(() => {
    api.me().then(r => { setMe(r.user); setAuthRequired(r.authRequired); }).catch(() => {});
  }, []);

  const loadAudit = () => {
    api.listAudit(100).then(r => setAuditEntries(r.entries || [])).catch(() => setAuditEntries([]));
  };

  const signOut = async () => {
    try { await api.logout(); } catch { /* ignore */ }
    auth.setToken('');
    toast('Signed out', 'info');
    setTimeout(() => window.location.reload(), 300);
  };

  const generateShareLink = () => {
    const data = { measurements, rows, config };
    // Encode the full schema (no truncation) so the link actually round-trips.
    // Stored in the hash fragment to keep it off the server / out of logs.
    const encoded = btoa(encodeURIComponent(JSON.stringify(data)));
    const link = `${window.location.origin}${window.location.pathname}#schema=${encoded}`;

    navigator.clipboard.writeText(link).then(
      () => toast('Share link copied to clipboard', 'success'),
      () => toast('Could not copy link to clipboard', 'error')
    );
  };

  const exportSchema = (format) => {
    // The snapshot is a page to read: the JSON import cannot take it back.
    if (format === 'documentation') {
      const { error } = generateDocs(measurements, rows, config);
      toast(error || `Schema exported as ${format}`, error ? 'error' : 'success');
      return;
    }
    const data = format === 'minimal'
      ? { measurements, rows: rows.map(({ sub, key }) => ({ sub, key })) }
      : { measurements, rows, config };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `plc-schema-${format}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`Schema exported as ${format}`, 'success');
  };

  const createVersion = async () => {
    const doc = {
      measurements: JSON.parse(JSON.stringify(measurements)),
      rows: JSON.parse(JSON.stringify(rows)),
      config: JSON.parse(JSON.stringify(config)),
    };

    // Persist to the server-side version store (durable, unlimited). Fall back to
    // localStorage (max 20) when the backend is unreachable — e.g. offline.
    try {
      const res = await api.saveSchemaVersion('default', doc, `Saved ${new Date().toISOString()}`);
      toast(`Version #${res.id} saved to server`, 'success');
    } catch {
      const version = { id: `v${Date.now()}`, timestamp: new Date().toISOString(), ...doc };
      const versions = JSON.parse(localStorage.getItem('bbf_schema_versions') || '[]');
      versions.unshift(version);
      localStorage.setItem('bbf_schema_versions', JSON.stringify(versions.slice(0, 20)));
      toast('Server unavailable — version saved locally', 'warn');
    }
  };

  return (
    <div className={styles.modal} style={{ maxWidth: 500, width: '90%' }} {...dialog} aria-label="Team Collaboration">
      <div className={styles.modalHeader}>
        <div className={styles.row}>
          <Sparkles size={20} color="var(--brand-orange)" />
          <h2 className={styles.headerTitle}>Team Collaboration</h2>
        </div>
        <button data-dialog-close className={styles.closeBtn} onClick={close} aria-label="Close"><X size={18} /></button>
      </div>

      <div className={styles.pad16}>
        {/* Account / session bar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          background: 'var(--snippet-bg)', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 12 }}>
          <span style={{ color: 'var(--text-muted)' }}>
            {me ? <>Signed in as <strong style={{ color: 'var(--text-main)' }}>{me.username}</strong> ({me.role})</>
                : authRequired ? 'Not signed in' : 'Auth disabled (local mode)'}
          </span>
          {me && <button onClick={signOut} style={{ background: 'none', border: '1px solid var(--border-color)', borderRadius: 6, padding: '4px 10px', color: 'var(--text-main)', cursor: 'pointer', fontSize: 11 }}>Sign out</button>}
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
          {['share', 'versions', 'export', 'activity'].map(tab => (
            <button
              key={tab}
              onClick={() => { setActiveTab(tab); if (tab === 'activity') loadAudit(); if (tab === 'versions') loadVersions(); }}
              style={{
                padding: '8px 16px', borderRadius: 6, border: 'none',
                background: activeTab === tab ? 'var(--accent-primary)' : 'var(--bg-surface)',
                color: activeTab === tab ? '#000' : 'var(--text-muted)',
                cursor: 'pointer', fontSize: 12, fontWeight: 500,
                textTransform: 'capitalize'
              }}
            >
              {tab === 'share' && 'Share'}
              {tab === 'versions' && 'Versions'}
              {tab === 'export' && 'Export'}
              {tab === 'activity' && 'Activity'}
            </button>
          ))}
        </div>

        {activeTab === 'activity' && (
          <div>
            <h4 className={styles.text13}>Recent Activity (audit log)</h4>
            {auditEntries === null ? (
              <div className={styles.dim12}>Loading…</div>
            ) : auditEntries.length === 0 ? (
              <div className={styles.dim12}>No recorded activity yet (or owner role required).</div>
            ) : (
              <div style={{ maxHeight: 280, overflow: 'auto', fontSize: 12 }}>
                {auditEntries.map(e => (
                  <div key={e.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '6px 8px', borderBottom: '1px solid var(--border-color)' }}>
                    <span style={{ color: 'var(--text-main)', fontFamily: 'monospace' }}>{e.action}{e.reason ? ` — ${e.reason}` : ''}</span>
                    <span style={{ color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>{e.actor} · {e.status} · {e.created_at}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'share' && (
          <div>
            <h4 className={styles.text13}>
              Share your schema with team members
            </h4>
            
            <div style={{
              background: 'var(--snippet-bg)', borderRadius: 8, padding: 16,
              marginBottom: 16
            }}>
              <p className={styles.muted12mb}>
                Generate a shareable link that contains your current schema data.
              </p>
              <button
                onClick={generateShareLink}
                className="btn btn-primary"
                style={{ background: 'var(--accent-primary)', width: '100%' }}
              >
                <Sparkles size={14} /> Generate Share Link
              </button>
            </div>

            <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>
              Note: Links contain encoded schema data. For full collaboration,
              use the Export feature and share the file directly.
            </div>
          </div>
        )}

        {activeTab === 'versions' && (
          <div>
            <h4 className={styles.text13}>
              Schema Version History
            </h4>
            
            <button
              onClick={createVersion}
              className="btn"
              style={{ background: 'var(--bg-surface)', width: '100%', marginBottom: 12 }}
            >
              <Plus size={14} /> Create New Version
            </button>

            {/* Server-backed sync (Epic 1) */}
            <div style={{ background: 'var(--snippet-bg)', borderRadius: 8, padding: 12, marginBottom: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-main)', cursor: 'pointer' }}>
                <input type="checkbox" checked={!!backendSync} onChange={e => {
                  setBackendSync(e.target.checked);
                  toast(e.target.checked ? 'Server sync enabled — resumes from server on launch' : 'Server sync disabled', 'info');
                }} />
                Sync with server (durable version history)
              </label>
              <button
                onClick={async () => {
                  try {
                    const loaded = await loadFromServer();
                    toast(loaded ? 'Loaded latest schema from server' : 'No server version yet', loaded ? 'success' : 'warn');
                  } catch { toast('Server unavailable', 'error'); }
                }}
                className="btn"
                style={{ background: 'var(--bg-surface)', width: '100%', marginTop: 10 }}
              >
                <ArrowRight size={14} /> Load Latest from Server
              </button>
            </div>

            <div style={{ fontSize: 11, color: 'var(--text-dim)', marginBottom: 12 }}>
              With server sync on, "Create New Version" commits a durable snapshot and the
              app resumes from the latest server version on launch. Off, versions are local
              (max 20). Create versions before significant changes to roll back easily.
            </div>

            <h4 style={{ fontSize: 13, color: 'var(--text-main)', marginBottom: 8 }}>Server Versions</h4>
            {serverVersions === null ? (
              <div className={styles.dim12}>Loading…</div>
            ) : serverVersions.length === 0 ? (
              <div className={styles.dim12}>No server versions yet.</div>
            ) : (
              <div style={{ maxHeight: 200, overflow: 'auto', fontSize: 12 }}>
                {serverVersions.map(v => (
                  <div key={v.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 8px', borderBottom: '1px solid var(--border-color)' }}>
                    <span style={{ color: 'var(--text-main)' }}>#{v.id} <span style={{ color: 'var(--text-dim)' }}>{v.message || '(no message)'} · {v.created_at}</span></span>
                    <button onClick={() => restore(v.id)} style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: 6, padding: '3px 10px', color: 'var(--text-main)', cursor: 'pointer', fontSize: 11, whiteSpace: 'nowrap' }}>Restore</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'export' && (
          <div>
            <h4 className={styles.text13}>
              Export for Team Sharing
            </h4>
            
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                onClick={() => exportSchema('full')}
                style={{
                  background: 'var(--bg-surface)', border: '1px solid var(--border-color)',
                  borderRadius: 8, padding: 12, color: 'var(--text-main)',
                  cursor: 'pointer', textAlign: 'left', fontSize: 12
                }}
              >
                <strong>Full Backup</strong> - All data including measurements, rows, and config
              </button>
              
              <button
                onClick={() => exportSchema('minimal')}
                style={{
                  background: 'var(--bg-surface)', border: '1px solid var(--border-color)',
                  borderRadius: 8, padding: 12, color: 'var(--text-main)',
                  cursor: 'pointer', textAlign: 'left', fontSize: 12
                }}
              >
                <strong>Minimal Export</strong> - Only measurements and field keys
              </button>
              
              <button
                onClick={() => exportSchema('documentation')}
                style={{
                  background: 'var(--bg-surface)', border: '1px solid var(--border-color)',
                  borderRadius: 8, padding: 12, color: 'var(--text-main)',
                  cursor: 'pointer', textAlign: 'left', fontSize: 12
                }}
              >
                <strong>Documentation Snapshot</strong> - An HTML page to read. It cannot be imported back, but like any file it can be edited
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ================================================================ */
/*  Beginner Wizard Modal                                           */
/* ================================================================ */

export function BeginnerWizardModal({ close, setRows, setMeasurements, setActiveModal, toast }) {
  const [step, setStep] = useState(1);
  const [selectedTemplate, setSelectedTemplate] = useState('');

  const templates = [
    {
      id: 'temperature',
      label: 'Temperature Monitoring',
      desc: 'Track temperature sensors with alerts',
      fields: 8
    },
    {
      id: 'production',
      label: 'Production Line',
      desc: 'Monitor assembly line metrics',
      fields: 12
    },
    {
      id: 'quality',
      label: 'Quality Control',
      desc: 'Track inspection and test results',
      fields: 10
    },
    {
      id: 'maintenance',
      label: 'Equipment Maintenance',
      desc: 'Log maintenance activities and alerts',
      fields: 6
    }
  ];

  const applyTemplate = (templateId) => {
    const template = templates.find(t => t.id === templateId);
    if (!template) return;

    const measId = `template_${templateId}`;
    const measLabel = template.label;
    
    // Add new measurement
    setMeasurements(prev => [...prev, {
      id: measId,
      label: measLabel,
      regStart: 'D5000',
      regEnd: 'D5020',
      color: 'var(--brand-orange)'
    }]);

    // Add template fields
    const templateFields = getTemplateFields(templateId);
    setRows(prev => [...prev, ...templateFields]);

    toast(`Added ${template.label} template with ${templateFields.length} fields`, 'success');
    setSelectedTemplate(templateId);
    // Advance to the success screen instead of closing immediately so step 3 is reachable.
    setStep(3);
  };

  const getTemplateFields = (templateId) => {
    switch (templateId) {
      case 'temperature':
        return [
          { sub: 'template_temperature', reg: 'D5000', off: 0, key: 'sensor_id', dtype: 'u16', itype: 'integer', w: '1W', pk: true, fk: '', nn: true, uq: false, def: '', tag: true, ai: false, chk: '', desc: 'Unique sensor identifier' },
          { sub: 'template_temperature', reg: 'D5001', off: 1, key: 'temperature', dtype: 'f32', itype: 'float', w: '2W', pk: false, fk: '', nn: true, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'Temperature reading in Celsius' },
          { sub: 'template_temperature', reg: 'D5003', off: 3, key: 'humidity', dtype: 'u16', itype: 'integer', w: '1W', pk: false, fk: '', nn: false, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'Humidity percentage' },
          { sub: 'template_temperature', reg: 'D5004', off: 4, key: 'status', dtype: 'bit0', itype: 'integer', w: '1W', pk: false, fk: '', nn: true, uq: false, def: '', tag: true, ai: false, chk: '', desc: 'Sensor online status' },
          { sub: 'template_temperature', reg: 'D5004', off: 4, key: 'alarm', dtype: 'bit1', itype: 'integer', w: '1W', pk: false, fk: '', nn: false, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'High temperature alarm' },
          { sub: 'template_temperature', reg: 'D5005', off: 5, key: 'location', dtype: 'u16', itype: 'integer', w: '1W', pk: false, fk: '', nn: false, uq: false, def: '', tag: true, ai: false, chk: '', desc: 'Location code' },
          { sub: 'template_temperature', reg: 'D5006', off: 6, key: 'last_update', dtype: 'u32', itype: 'integer', w: '2W', pk: false, fk: '', nn: true, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'Unix timestamp of last reading' },
        ];
      case 'production':
        return [
          { sub: 'template_production', reg: 'D5000', off: 0, key: 'line_id', dtype: 'u16', itype: 'integer', w: '1W', pk: true, fk: '', nn: true, uq: false, def: '', tag: true, ai: false, chk: '', desc: 'Production line identifier' },
          { sub: 'template_production', reg: 'D5001', off: 1, key: 'units_produced', dtype: 'u32', itype: 'integer', w: '2W', pk: false, fk: '', nn: true, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'Total units produced' },
          { sub: 'template_production', reg: 'D5003', off: 3, key: 'units_rejected', dtype: 'u16', itype: 'integer', w: '1W', pk: false, fk: '', nn: false, uq: false, def: '0', tag: false, ai: false, chk: '', desc: 'Rejected units count' },
          { sub: 'template_production', reg: 'D5004', off: 4, key: 'speed', dtype: 'u16', itype: 'integer', w: '1W', pk: false, fk: '', nn: false, uq: false, def: '', tag: true, ai: false, chk: '', desc: 'Line speed in units/min' },
          { sub: 'template_production', reg: 'D5005', off: 5, key: 'efficiency', dtype: 'f32', itype: 'float', w: '2W', pk: false, fk: '', nn: false, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'Efficiency percentage' },
        ];
      case 'quality':
        return [
          { sub: 'template_quality', reg: 'D5000', off: 0, key: 'batch_id', dtype: 'u16', itype: 'integer', w: '1W', pk: true, fk: '', nn: true, uq: false, def: '', tag: true, ai: false, chk: '', desc: 'Batch identifier' },
          { sub: 'template_quality', reg: 'D5001', off: 1, key: 'inspection_result', dtype: 'u16', itype: 'integer', w: '1W', pk: false, fk: '', nn: true, uq: false, def: '', tag: true, ai: false, chk: '', desc: '0=Pass, 1=Fail, 2=Review' },
          { sub: 'template_quality', reg: 'D5002', off: 2, key: 'defect_count', dtype: 'u16', itype: 'integer', w: '1W', pk: false, fk: '', nn: false, uq: false, def: '0', tag: false, ai: false, chk: '', desc: 'Number of defects found' },
          { sub: 'template_quality', reg: 'D5003', off: 3, key: 'inspector_id', dtype: 'u16', itype: 'integer', w: '1W', pk: false, fk: '', nn: true, uq: false, def: '', tag: true, ai: false, chk: '', desc: 'Inspector employee ID' },
        ];
      case 'maintenance':
        return [
          { sub: 'template_maintenance', reg: 'D5000', off: 0, key: 'equipment_id', dtype: 'u16', itype: 'integer', w: '1W', pk: true, fk: '', nn: true, uq: false, def: '', tag: true, ai: false, chk: '', desc: 'Equipment identifier' },
          { sub: 'template_maintenance', reg: 'D5001', off: 1, key: 'maintenance_type', dtype: 'u16', itype: 'integer', w: '1W', pk: false, fk: '', nn: true, uq: false, def: '', tag: true, ai: false, chk: '', desc: '1=Preventive, 2=Corrective, 3=Inspection' },
          { sub: 'template_maintenance', reg: 'D5002', off: 2, key: 'status', dtype: 'bit0', itype: 'integer', w: '1W', pk: false, fk: '', nn: true, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'Maintenance in progress' },
          { sub: 'template_maintenance', reg: 'D5002', off: 2, key: 'completed', dtype: 'bit1', itype: 'integer', w: '1W', pk: false, fk: '', nn: false, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'Maintenance completed' },
        ];
      default:
        return [];
    }
  };

  return (
    <div className={styles.modal} style={{ maxWidth: 550, width: '90%' }} {...dialog} aria-label="Quick Start Wizard">
      <div className={styles.modalHeader}>
        <div className={styles.row}>
          <Lightbulb size={20} color="var(--brand-orange)" />
          <h2 className={styles.headerTitle}>Quick Start Wizard</h2>
        </div>
        <button data-dialog-close className={styles.closeBtn} onClick={close} aria-label="Close"><X size={18} /></button>
      </div>

      <div className={styles.pad16}>
        <div style={{
          display: 'flex', gap: 8, marginBottom: 20,
          justifyContent: 'center'
        }}>
          {[1, 2, 3].map(s => (
            <div key={s} style={{
              width: 40, height: 4, borderRadius: 2,
              background: step >= s ? 'var(--accent-primary)' : 'var(--border-color)'
            }} />
          ))}
        </div>

        {step === 1 && (
          <div>
            <h3 style={{ fontSize: 14, color: 'var(--text-main)', marginBottom: 12, textAlign: 'center' }}>
              What would you like to do?
            </h3>
            
            <div style={{ display: 'grid', gap: 12 }}>
              <button
                onClick={() => setStep(2)}
                style={{
                  background: 'var(--bg-surface)', border: '1px solid var(--border-color)',
                  borderRadius: 8, padding: 16, cursor: 'pointer',
                  textAlign: 'left', color: 'var(--text-main)'
                }}
              >
                <div className={styles.cardTitle}>Start from a template</div>
                <div className={styles.muted12}>Use a pre-built schema for common PLC applications</div>
              </button>
              
              <button
                onClick={() => { close(); setActiveModal('reveng'); }}
                style={{
                  background: 'var(--bg-surface)', border: '1px solid var(--border-color)',
                  borderRadius: 8, padding: 16, cursor: 'pointer',
                  textAlign: 'left', color: 'var(--text-main)'
                }}
              >
                <div className={styles.cardTitle}>Import existing</div>
                <div className={styles.muted12}>From a database, a file or pasted text</div>
              </button>
              
              <button
                onClick={() => { close(); setActiveModal('newMeasurement'); }}
                style={{
                  background: 'var(--bg-surface)', border: '1px solid var(--border-color)',
                  borderRadius: 8, padding: 16, cursor: 'pointer',
                  textAlign: 'left', color: 'var(--text-main)'
                }}
              >
                <div className={styles.cardTitle}>Build from scratch</div>
                <div className={styles.muted12}>Create a custom schema tailored to your needs</div>
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div>
            <h3 style={{ fontSize: 14, color: 'var(--text-main)', marginBottom: 12, textAlign: 'center' }}>
              Choose a template
            </h3>
            
            <div style={{ display: 'grid', gap: 10 }}>
              {templates.map(t => (
                <button
                  key={t.id}
                  onClick={() => applyTemplate(t.id)}
                  style={{
                    background: selectedTemplate === t.id ? 'var(--bg-surface)' : 'var(--bg-main)',
                    border: selectedTemplate === t.id ? '2px solid var(--accent-primary)' : '1px solid var(--border-color)',
                    borderRadius: 8, padding: 12, cursor: 'pointer',
                    textAlign: 'left', color: 'var(--text-main)'
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>{t.label}</div>
                  <div className={styles.hint}>{t.desc}</div>
                  <div style={{ fontSize: 10, color: 'var(--text-dim)', marginTop: 4 }}>{t.fields} fields • Ready to use</div>
                </button>
              ))}
            </div>
            
            <button
              onClick={() => setStep(1)}
              style={{
                background: 'none', border: 'none', color: 'var(--text-muted)',
                fontSize: 12, marginTop: 16, cursor: 'pointer'
              }}
            >
              ← Back
            </button>
          </div>
        )}

        {step === 3 && (
          <div style={{ textAlign: 'center' }}>
            <h3 style={{ fontSize: 16, color: 'var(--text-main)', marginBottom: 8 }}>
              Schema created
            </h3>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 20 }}>
              Start adding fields in the Table Editor.
            </p>
            <button
              onClick={close}
              className="btn btn-primary"
              style={{ background: 'var(--accent-primary)' }}
            >
              Start Editing →
            </button>
          </div>
        )}
      </div>
    </div>
  );
}