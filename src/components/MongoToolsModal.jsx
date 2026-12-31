import React, { useMemo, useState } from 'react';
import { X, Braces, Plus, Trash2, ArrowUp } from 'lucide-react';
import { api } from '../utils/api';
import { MONGO_TEMPLATES, templatesFor, searchTemplates } from '../utils/mongoTemplates';
import { STAGE_OPS, BSON_TYPES } from '../../server/mongoTools.js';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';
import { confirmTarget } from '../utils/applyMigration';

/**
 * Parse one pipeline stage's spec as typed.
 *
 * JSON for everything, except $limit/$skip (a whole number) and $count/$unwind,
 * whose spec may be a bare string ("total", "$items"). Returned as a result
 * rather than thrown so a half-typed stage shows its error in place.
 */
function parseSpec(op, text) {
  const t = String(text ?? '').trim();
  if (op === '$limit' || op === '$skip') {
    return /^\d+$/.test(t) ? { ok: true, value: Number(t) } : { ok: false, error: `${op} needs a whole number.` };
  }
  try {
    return { ok: true, value: JSON.parse(t || '{}') };
  } catch (e) {
    if ((op === '$count' || op === '$unwind') && t) return { ok: true, value: t };
    return { ok: false, error: `Not valid JSON: ${e.message}` };
  }
}

const TABS = [['aggregate', 'Aggregation'], ['validator', 'Validator'], ['edit', 'Edit fields'], ['templates', 'Templates']];
const TAB_KEY = 'bbf_mongo_tools_tab';

/**
 * The tab this modal was last left on.
 *
 * Reopening on Aggregation when you have spent the morning in Edit fields is a
 * click of pure tax. The stored id is checked against the tab list rather than
 * trusted: a renamed tab or a hand-edited value would otherwise reopen the
 * modal with an empty body and no way back except the keyboard.
 *
 * Guarded because reading localStorage THROWS — it is not merely null — in a
 * private window and under Electron's file:// origin.
 */
function rememberedTab() {
  try {
    const saved = localStorage.getItem(TAB_KEY);
    return TABS.some(([id]) => id === saved) ? saved : 'aggregate';
  } catch { return 'aggregate'; }
}

function rememberTab(id) {
  try { localStorage.setItem(TAB_KEY, id); } catch { /* storage unavailable or full */ }
}

/** A field value as typed: JSON when it parses (123, true, {"a":1}), else the text itself. */
function parseValue(text) {
  try { return JSON.parse(text); } catch { return String(text ?? ''); }
}

/**
 * MongoToolsModal — the three things a Mongo workbench needs beyond find():
 * an aggregation pipeline builder, a $jsonSchema validator, and nested field
 * edits. The server (mongoTools.js) builds the command documents and refuses a
 * bogus stage or a `$`-prefixed path; filters and specs are Extended JSON, so
 * {"_id":{"$oid":"…"}} matches a real ObjectId.
 */
export default function MongoToolsModal({ connection, database, collections = [], onClose, toast }) {
  const [tab, setTab] = useState(rememberedTab);
  const [collection, setCollection] = useState(collections[0] || '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const call = async (body) => {
    setBusy(true); setError(null);
    try {
      // An aggregation only reads (the server refuses $out and $merge); these two write.
      if ((body.op === 'applyValidator' || body.op === 'update')
        && !await confirmTarget(connection.id, `change the collection ${collection}`, toast)) return { success: false };
      const r = await api.mongoOp({ connectionId: connection.id, database, collection, ...body });
      if (!r.success) {
        setError(r.code === 'READ_ONLY' ? 'The server is read-only. Restart it with ALLOW_DB_WRITES=1 to change the database.' : r.error || 'The operation failed.');
      }
      return r;
    } catch (e) { setError(e.message); return { success: false }; } finally { setBusy(false); }
  };

  return (
    <div className={base.backdrop} onClick={busy ? undefined : onClose}>
      <div className={[base.modal, 'u-width-min-860px-96vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="MongoDB tools">
        <div className={base.head}>
          <div>
            <h2 className={base.title}><Braces size={17} /> MongoDB tools — {connection?.name}</h2>
            <p className={base.sub}>Filters and stage specs are Extended JSON: write an ObjectId as {'{"$oid":"…"}'} and a date as {'{"$date":"2024-01-01T00:00:00Z"}'}.</p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} disabled={busy} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          <div className={extra.row}>
            <div role="tablist" className={extra.row}>
              {TABS.map(([id, label]) => (
                <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? extra.btnPrimary : base.btnGhost} onClick={() => { setTab(id); setError(null); rememberTab(id); }}>{label}</button>
              ))}
            </div>
            <label className={extra.field}>Collection
              <input list="mongo-collections" value={collection} onChange={(e) => setCollection(e.target.value)} aria-label="Collection" />
              <datalist id="mongo-collections">{collections.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
          </div>

          {error && <div className={base.errBox} role="alert">{error}</div>}

          {tab === 'aggregate' && <Aggregate call={call} busy={busy} collection={collection} />}
          {tab === 'validator' && <Validator call={call} busy={busy} collection={collection} toast={toast} />}
          {tab === 'edit' && <EditFields call={call} busy={busy} collection={collection} toast={toast} />}
          {tab === 'templates' && <Templates collection={collection} toast={toast} />}
        </div>
      </div>
    </div>
  );
}

function Aggregate({ call, busy, collection }) {
  const [stages, setStages] = useState([{ op: '$match', spec: '{}' }]);
  const [out, setOut] = useState(null);
  const parsed = useMemo(() => stages.map((s) => parseSpec(s.op, s.spec)), [stages]);
  const valid = parsed.every((p) => p.ok);
  const set = (i, patch) => setStages((ss) => ss.map((s, k) => (k === i ? { ...s, ...patch } : s)));

  const run = async () => {
    const r = await call({ op: 'aggregate', stages: stages.map((s, i) => ({ op: s.op, spec: parsed[i].value })) });
    if (r.success) setOut(r);
  };

  return (
    <div>
      {stages.map((s, i) => (
        <div key={i} className={[extra.row, 'u-align-items-flex-start u-margin-bottom-6px'].filter(Boolean).join(' ')} aria-label={`Stage ${i + 1}`}>
          <select value={s.op} onChange={(e) => set(i, { op: e.target.value })} aria-label={`Stage ${i + 1} operator`}>
            {STAGE_OPS.map((op) => <option key={op} value={op}>{op}</option>)}
          </select>
          <label className={[extra.field, 'u-flex-1'].filter(Boolean).join(' ')}>
            <textarea value={s.spec} onChange={(e) => set(i, { spec: e.target.value })} aria-label={`Stage ${i + 1} spec`} className="u-min-height-44px" />
            {!parsed[i].ok && <span className={base.warn}>{parsed[i].error}</span>}
          </label>
          <button className={base.btnGhost} disabled={i === 0} onClick={() => setStages((ss) => { const n = [...ss]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; return n; })} aria-label={`Move stage ${i + 1} up`}><ArrowUp size={12} /></button>
          <button className={base.btnGhost} onClick={() => setStages((ss) => ss.filter((_, k) => k !== i))} aria-label={`Remove stage ${i + 1}`}><Trash2 size={12} /></button>
        </div>
      ))}
      <div className={extra.row}>
        <button className={base.btnGhost} onClick={() => setStages((ss) => [...ss, { op: '$group', spec: '{"_id":"$field","n":{"$sum":1}}' }])}><Plus size={12} /> Add stage</button>
        <button className={extra.btnPrimary} disabled={busy || !valid || !collection} onClick={run}>Run pipeline</button>
      </div>
      {out && (
        <div aria-label="Aggregation result">
          <div className={base.stats}>{out.rows.length} document{out.rows.length === 1 ? '' : 's'}</div>
          <pre className={extra.stmts}>{out.rows.map((d) => JSON.stringify(d)).join('\n')}</pre>
          <div className={extra.muted}>Ran: <span className={extra.mono}>{JSON.stringify(out.pipeline)}</span></div>
        </div>
      )}
    </div>
  );
}

const blankField = () => ({ name: '', type: 'string', required: false, enum: '', min: '', max: '', pattern: '' });

function Validator({ call, busy, collection, toast }) {
  const [fields, setFields] = useState([blankField()]);
  const [allowOthers, setAllowOthers] = useState(true);
  const [level, setLevel] = useState('strict');
  const [applied, setApplied] = useState(null);
  const set = (i, patch) => setFields((fs) => fs.map((f, k) => (k === i ? { ...f, ...patch } : f)));

  const apply = async () => {
    const spec = fields.filter((f) => f.name.trim()).map((f) => ({
      name: f.name.trim(),
      type: f.type || undefined,
      required: f.required,
      enum: f.enum.trim() ? f.enum.split(',').map((v) => parseValue(v.trim())) : undefined,
      min: f.min, max: f.max, pattern: f.pattern || undefined,
    }));
    const r = await call({ op: 'applyValidator', fields: spec, additionalProperties: allowOthers, level });
    if (r.success) { setApplied(r.validator); toast?.(`Validator applied to ${collection}`, 'success'); }
  };

  return (
    <div>
      <table className={extra.table} aria-label="Validator fields">
        <thead><tr><th>Field</th><th>BSON type</th><th>Required</th><th>Allowed values</th><th>Min</th><th>Max</th><th>Pattern</th><th></th></tr></thead>
        <tbody>
          {fields.map((f, i) => (
            <tr key={i}>
              <td><input value={f.name} onChange={(e) => set(i, { name: e.target.value })} aria-label={`Field ${i + 1} name`} /></td>
              <td>
                <select value={f.type} onChange={(e) => set(i, { type: e.target.value })} aria-label={`Field ${i + 1} type`}>
                  <option value="">any</option>
                  {BSON_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </td>
              <td><input type="checkbox" checked={f.required} onChange={(e) => set(i, { required: e.target.checked })} aria-label={`Field ${i + 1} required`} /></td>
              <td><input value={f.enum} placeholder="a, b, c" onChange={(e) => set(i, { enum: e.target.value })} aria-label={`Field ${i + 1} allowed values`} /></td>
              <td><input className="u-width-56px" value={f.min} onChange={(e) => set(i, { min: e.target.value })} aria-label={`Field ${i + 1} min`} /></td>
              <td><input className="u-width-56px" value={f.max} onChange={(e) => set(i, { max: e.target.value })} aria-label={`Field ${i + 1} max`} /></td>
              <td><input value={f.pattern} onChange={(e) => set(i, { pattern: e.target.value })} aria-label={`Field ${i + 1} pattern`} /></td>
              <td><button className={base.btnGhost} onClick={() => setFields((fs) => fs.filter((_, k) => k !== i))} aria-label={`Remove field ${i + 1}`}><Trash2 size={12} /></button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={extra.row}>
        <button className={base.btnGhost} onClick={() => setFields((fs) => [...fs, blankField()])}><Plus size={12} /> Add field</button>
        <label className={base.check}><input type="checkbox" checked={allowOthers} onChange={(e) => setAllowOthers(e.target.checked)} /> Allow fields not listed</label>
        <label className={extra.field}>Validation level
          <select value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Validation level">
            <option value="strict">strict — every insert and update</option>
            <option value="moderate">moderate — leave existing invalid documents editable</option>
          </select>
        </label>
        <button className={extra.btnPrimary} disabled={busy || !collection || !fields.some((f) => f.name.trim())} onClick={apply}>Apply validator</button>
      </div>
      {applied && <pre className={extra.stmts} aria-label="Applied validator">{JSON.stringify(applied, null, 2)}</pre>}
    </div>
  );
}

function EditFields({ call, busy, collection, toast }) {
  const [filter, setFilter] = useState('{}');
  const [edits, setEdits] = useState([{ path: '', value: '', remove: false }]);
  const [out, setOut] = useState(null);
  const filterParsed = useMemo(() => { try { return { ok: true, value: JSON.parse(filter || '{}') }; } catch (e) { return { ok: false, error: e.message }; } }, [filter]);
  const set = (i, patch) => setEdits((es) => es.map((e, k) => (k === i ? { ...e, ...patch } : e)));

  const run = async () => {
    const list = edits.filter((e) => e.path.trim()).map((e) => (e.remove
      ? { path: e.path.trim(), remove: true }
      : { path: e.path.trim(), value: parseValue(e.value) }));
    const r = await call({ op: 'update', filter: filterParsed.value, edits: list });
    if (r.success) {
      setOut(r);
      toast?.(r.matched ? `Updated ${r.modified} document` : 'No document matched the filter', r.matched ? 'success' : 'error');
    }
  };

  return (
    <div>
      <label className={extra.field}>Filter — the first matching document is updated
        <textarea value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter" className="u-min-height-44px" />
        {!filterParsed.ok && <span className={base.warn}>Not valid JSON: {filterParsed.error}</span>}
      </label>
      <table className={extra.table} aria-label="Field edits">
        <thead><tr><th>Dotted path</th><th>New value</th><th>Remove</th><th></th></tr></thead>
        <tbody>
          {edits.map((e, i) => (
            <tr key={i}>
              <td><input value={e.path} placeholder="address.city  or  items.0.qty" onChange={(ev) => set(i, { path: ev.target.value })} aria-label={`Edit ${i + 1} path`} /></td>
              <td><input value={e.value} disabled={e.remove} placeholder='"text", 42, true, {"a":1}' onChange={(ev) => set(i, { value: ev.target.value })} aria-label={`Edit ${i + 1} value`} /></td>
              <td><input type="checkbox" checked={e.remove} onChange={(ev) => set(i, { remove: ev.target.checked })} aria-label={`Edit ${i + 1} remove`} /></td>
              <td><button className={base.btnGhost} onClick={() => setEdits((es) => es.filter((_, k) => k !== i))} aria-label={`Remove edit ${i + 1}`}><Trash2 size={12} /></button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={extra.row}>
        <button className={base.btnGhost} onClick={() => setEdits((es) => [...es, { path: '', value: '', remove: false }])}><Plus size={12} /> Add edit</button>
        <button className={extra.btnPrimary} disabled={busy || !collection || !filterParsed.ok || !edits.some((e) => e.path.trim())} onClick={run}>Update</button>
      </div>
      {out && (
        <div className={base.okBox} aria-label="Update result">
          Matched {out.matched}, modified {out.modified}.
          <pre className={extra.stmts}>{JSON.stringify(out.update)}</pre>
        </div>
      )}
    </div>
  );
}


/**
 * Templates — the shapes you otherwise look up every time.
 *
 * A Mongo command editor is a blank box, and the cost of that is not knowing
 * the syntax, it is not remembering the SHAPE of a $lookup or a $facet. These
 * are copied to the clipboard rather than executed: a template carries
 * placeholder collection and field names, so running one unedited would either
 * fail or, for the write templates, touch the wrong documents.
 */
function Templates({ collection, toast }) {
  const [q, setQ] = React.useState('');
  const [group, setGroup] = React.useState('');

  const groups = React.useMemo(
    () => [...new Set(MONGO_TEMPLATES.map((t) => t.group))],
    [],
  );
  const list = React.useMemo(() => {
    const found = q.trim() ? searchTemplates(q) : MONGO_TEMPLATES;
    if (!group) return found;
    // Intersect with the group listing rather than filtering by hand, so the
    // grouping stays defined in one place (utils/mongoTemplates.js).
    const inGroup = new Set(templatesFor(group).map((t) => t.id));
    return found.filter((t) => inGroup.has(t.id));
  }, [q, group]);

  const copy = (t) => {
    // The placeholder collection is replaced with the one in the picker when
    // there is one, because that is the single edit everybody makes anyway.
    const text = collection
      ? t.command.replace(/db\.(collection|<collection>|coll)\b/g, `db.${collection}`)
      : t.command;
    navigator.clipboard?.writeText(text).then(
      () => toast?.(`${t.label} copied`, 'success'),
      () => toast?.('Clipboard unavailable', 'error'),
    );
  };

  return (
    <div>
      <div className={[extra.row, 'u-margin-bottom-10px'].filter(Boolean).join(' ')}>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search templates\u2026"
          aria-label="Search templates"
        />
        <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Template group">
          <option value="">All groups</option>
          {groups.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
        <span className="u-font-size-11px u-opacity-0p6">{list.length}</span>
      </div>

      {!list.length && <p className="u-font-size-13px">No template matches that.</p>}

      <div className="u-max-height-52vh u-overflow-auto">
        {list.map((t) => (
          <div key={t.id} className="u-padding-8px-0 u-border-top-1px-solid-border-color">
            <div className="u-display-flex u-align-items-baseline u-gap-8px">
              <strong className="u-font-size-13px">{t.label}</strong>
              <span className="u-font-size-10px u-opacity-0p6">{t.group}</span>
              <button type="button" className={[base.btnGhost, 'u-margin-left-auto'].filter(Boolean).join(' ')} onClick={() => copy(t)}>
                Copy
              </button>
            </div>
            <div className="u-font-size-11px u-opacity-0p75 u-margin-2px-0-4px">{t.description}</div>
            <pre className="u-margin-0 u-font-size-11px u-white-space-pre-wrap u-opacity-0p9">{t.command}</pre>
          </div>
        ))}
      </div>
    </div>
  );
}
