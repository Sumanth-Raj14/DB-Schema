import React, { useState, useRef, useMemo, useEffect } from 'react';
import { useSchema } from '../contexts/SchemaContext';
import styles from './Modals.module.css';
import { AIAssistantModal, CollaborationModal, BeginnerWizardModal } from './AIFeatures';
import { diffSchemas, generateMigration } from '../utils/schemaDiff';
import { toFlyway, toLiquibaseYaml, toLiquibaseXml } from '../utils/migrationExport';
import { analyzeSchema } from '../utils/schemaHealth';
import { parseSqlDump } from '../utils/sqlDumpParser';
import { fromDBML, fromPrisma, fromJSONSchema, fromMermaid, fromGraphQL, fromProtobuf, fromAvro, fromDocuments, fromElasticMapping, fromLineProtocol } from '../utils/formats';
import { fromQuickDBD } from '../utils/formats/fromQuickDBD';
import { fromMwb } from '../utils/formats/fromMwb';
import { flattenRelational, mergeImport } from '../utils/formats/importModel';
import { buildRelationalSchema, isSystemDatabase } from '../utils/relationalModel';
import { mergeDetail, pendingSchemas } from '../utils/lazySchema';
import { api } from '../utils/api';
import Diagnostics from './Diagnostics';
import ShortcutsModal from './ShortcutsModal';
import { dialog } from '../utils/dialog';
import { handoff } from './handoff';

/* unique row id for imported rows (module scope: only ever called from event handlers) */
const genRowId = () => Date.now() + Math.random();

/* ================================================================ */
/*  Root Modals component                                            */
/* ================================================================ */

export default function Modals() {
  const {
    measurements, setMeasurements,
    rows, setRows,
    config, setConfig,
    activeModal, setActiveModal,
    SWATCHES, toast,
    addMeasurement, updateMeasurement, deleteMeasurement, duplicateMeasurement,
    setActiveTab, setEditorLane,
  } = useSchema();

  const close = () => setActiveModal(null);

  /* click-outside-to-close: only if click target IS the overlay */
  const onOverlayClick = (e) => {
    if (e.target === e.currentTarget) close();
  };

  const shared = {
    close, measurements, setMeasurements,
    rows, setRows, config, setConfig,
    SWATCHES, toast,
    addMeasurement, updateMeasurement, deleteMeasurement, duplicateMeasurement,
    setActiveModal,
  };

  const revEng = <RevEngModal {...shared} showDesigner={() => { setEditorLane('plc'); setActiveTab('diagram'); }} />;
  const windows = {
    validator: <ValidatorModal {...shared} />,
    testdata: <TestDataModal {...shared} />,
    diff: <DiffModal {...shared} />,
    reveng: revEng,
    sqlImport: revEng,
    lp: <LineProtocolModal {...shared} />,
    newMeasurement: <MeasurementModal {...shared} mode="new" />,
    editMeasurement: <MeasurementModal {...shared} mode="edit" />,
    config: <ConfigModal {...shared} />,
    importCSV: <ImportModal {...shared} importType="csv" />,
    importJSON: <ImportModal {...shared} importType="json" />,
    confirm: <ConfirmModal {...shared} />,
    shortcuts: <ShortcutsModal {...shared} />,
    importSchema: <ImportSchemaModal {...shared} />,
    aiAssistant: <AIAssistantModal {...shared} />,
    collaboration: <CollaborationModal {...shared} />,
    beginnerWizard: <BeginnerWizardModal {...shared} />,
  };
  // Any other window (see App.jsx) paints its own overlay. A second, empty one
  // here would lie over it, blurred, and close it on the first click.
  if (!windows[activeModal]) return null;

  return (
    <div className={styles.overlay} onClick={onOverlayClick}>
      <React.Fragment key={activeModal}>{windows[activeModal]}</React.Fragment>
    </div>
  );
}

/* ================================================================ */
/*  1. ValidatorModal                                                */
/* ================================================================ */

const scoreColor = (v) => (v >= 90 ? '#10b981' : v >= 70 ? '#f59e0b' : '#ef4444');

const Bar = ({ label, value }) => (
  <div className="u-flex-1 u-min-width-110px">
    <div className="u-display-flex u-justify-content-space-between u-font-size-11px u-color-text-dim">
      <span className="u-text-transform-capitalize">{label}</span><span style={{ color: scoreColor(value), fontWeight: 700 }}>{value}</span>
    </div>
    <div className="u-height-5px u-background-bg-main u-border-radius-3px u-margin-top-3px">
      <div style={{ width: `${value}%`, height: '100%', background: scoreColor(value), borderRadius: 3 }} />
    </div>
  </div>
);

function ValidatorModal({ close, measurements, rows }) {
  const { issues, score, counts, suggestions } = analyzeSchema(measurements, rows);

  const getClass = (type) => {
    if (type === 'error') return styles.diffRem;
    if (type === 'warn') return styles.diffMod;
    if (type === 'info') return styles.diffInfo;
    return styles.diffAdd;
  };

  const getIcon = (type) => {
    if (type === 'error') return '\u274C';
    if (type === 'warn') return '\u26A0\uFE0F';
    return '\u2139\uFE0F';
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-560px`} {...dialog} aria-label="Schema Validation & Health">
      <h3 className={styles.title}>Schema Validation &amp; Health</h3>

      <div className="u-display-flex u-align-items-center u-gap-16px u-margin-bottom-14px">
        <div className="u-text-align-center">
          <div style={{ fontSize: 34, fontWeight: 800, color: scoreColor(score.overall), lineHeight: 1 }}>{score.overall}</div>
          <div className="u-font-size-10px u-color-text-dim">Health</div>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', flex: 1 }}>
          <Bar label="architecture" value={score.architecture} />
          <Bar label="performance" value={score.performance} />
          <Bar label="security" value={score.security} />
          <Bar label="maintainability" value={score.maintainability} />
        </div>
      </div>
      <div className="u-font-size-12px u-color-text-dim u-margin-bottom-8px">
        {counts.error} errors · {counts.warn} warnings · {counts.info} info
      </div>

      <div className={styles.diffResults}>
        {issues.length === 0 ? (
          <div className={styles.validMsg}>Schema valid — no issues found.</div>
        ) : (
          issues.map((iss, i) => (
            <div key={i} className={getClass(iss.severity)}>
              {getIcon(iss.severity)} <span className="u-opacity-0p6">[{iss.dimension}]</span> {iss.msg}
            </div>
          ))
        )}
      </div>
      {suggestions && suggestions.length > 0 && (
        <div className="u-margin-top-12px">
          <div className="u-font-size-12px u-font-weight-700 u-color-text-main u-margin-bottom-6px">
            Suggestions ({suggestions.length})
          </div>
          <div className="u-max-height-160px u-overflow-auto u-font-size-12px">
            {suggestions.map((s, i) => (
              <div key={i} className="u-padding-4px-6px u-color-text-muted">
                <span className="u-opacity-0p6">[{s.kind}]</span> {s.msg}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className={styles.footer}>
        <button data-dialog-close className="btn" onClick={close}>Close</button>
      </div>
    </div>
  );
}

/* ================================================================ */
/*  2. TestDataModal                                                 */
/* ================================================================ */

function TestDataModal({ close, measurements, rows }) {
  const [count, setCount] = useState(10);
  const [format, setFormat] = useState('csv');

  const generate = () => {
    let output = '';
    if (format === 'sql') output = `-- Test data generated ${new Date().toISOString()}\n\n`;
    const allData = {};

    measurements.forEach(m => {
      const mRows = rows.filter(r => r.sub === m.id && r.key);
      if (mRows.length === 0) return;

      const fields = mRows.map(r => ({ name: r.key, dtype: r.dtype.toLowerCase(), itype: r.itype }));
      const tname = m.id.replace(/[^a-zA-Z0-9_]/g, '_');
      const dataRows = [];

      for (let i = 0; i < count; i++) {
        const row = { timestamp: new Date(Date.now() - Math.random() * 86400000 * 7).toISOString() };
        fields.forEach(f => {
          if (f.itype === 'float') row[f.name] = parseFloat((Math.random() * 200 - 50).toFixed(3));
          else if (f.dtype.startsWith('bit')) row[f.name] = Math.random() > 0.5 ? 1 : 0;
          else if (f.dtype === 'i32' || f.dtype === 'u32') row[f.name] = Math.floor(Math.random() * 4294967295);
          else row[f.name] = Math.floor(Math.random() * 65535);
        });
        dataRows.push(row);
      }

      allData[tname] = dataRows;

      if (format === 'sql') {
        dataRows.forEach(row => {
          const cols = Object.keys(row);
          const vals = cols.map(c => typeof row[c] === 'string' ? `'${row[c]}'` : row[c]);
          output += `INSERT INTO ${tname} (${cols.join(',')}) VALUES (${vals.join(',')});\n`;
        });
        output += '\n';
      } else if (format === 'csv' && dataRows.length > 0) {
        output += `# ${m.label}\n`;
        const cols = Object.keys(dataRows[0]);
        output += cols.join(',') + '\n';
        dataRows.forEach(row => {
          output += cols.map(c => row[c]).join(',') + '\n';
        });
        output += '\n';
      }
    });

    let blob, filename;
    if (format === 'json') {
      blob = new Blob([JSON.stringify(allData, null, 2)], { type: 'application/json' });
      filename = 'test_data.json';
    } else if (format === 'csv') {
      blob = new Blob([output], { type: 'text/csv' });
      filename = 'test_data.csv';
    } else {
      blob = new Blob([output], { type: 'text/plain' });
      filename = 'test_data.sql';
    }

    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    close();
  };

  return (
    <div className={`${styles.modal} anime-popup`} {...dialog} aria-label="Generate Test Data">
      <h3 className={styles.title}>Generate Test Data</h3>
      <label className={styles.label}>Rows per measurement</label>
      <input
        type="number" className={styles.input}
        value={count} onChange={e => setCount(Number(e.target.value))}
        min="1" max="1000"
      />
      <label className={styles.label}>Export format</label>
      <select className={styles.select} value={format} onChange={e => setFormat(e.target.value)}>
        <option value="csv">CSV</option>
        <option value="json">JSON</option>
        <option value="sql">SQL INSERT statements</option>
      </select>
      <div className={styles.footer}>
        <button data-dialog-close className="btn" onClick={close}>Cancel</button>
        <button className="btn btn-g" onClick={generate}>Generate</button>
      </div>
    </div>
  );
}

/* ================================================================ */
/*  3. DiffModal                                                     */
/* ================================================================ */

function DiffModal({ close, measurements, rows, toast }) {
  // Saved snapshots written by the Collaboration > Versions feature.
  const versions = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('bbf_schema_versions') || '[]'); } catch { return []; }
  }, []);

  const [baseSource, setBaseSource] = useState(versions.length ? 'version' : 'paste');
  const [versionId, setVersionId] = useState(versions[0]?.id || '');
  const [pasteText, setPasteText] = useState('');
  const [dialect, setDialect] = useState('postgresql');
  const [diff, setDiff] = useState(null);
  const [migration, setMigration] = useState(null); // { forward, rollback }

  const current = { measurements, rows };

  const resolveBase = () => {
    if (baseSource === 'version') {
      const v = versions.find(x => x.id === versionId);
      if (!v) { toast('Select a version', 'error'); return null; }
      return { measurements: v.measurements || [], rows: v.rows || [] };
    }
    // paste — accept full export {measurements, rows|fields} or a bare rows array
    try {
      const data = JSON.parse(pasteText);
      if (Array.isArray(data)) {
        const subs = [...new Set(data.map(r => r.sub).filter(Boolean))];
        return { measurements: subs.map(s => ({ id: s, label: s })), rows: data };
      }
      return { measurements: data.measurements || [], rows: data.rows || data.fields || [] };
    } catch {
      toast('Invalid JSON', 'error');
      return null;
    }
  };

  const compare = () => {
    const base = resolveBase();
    if (!base) return;
    // base = old, current = new. Migration moves base -> current.
    const d = diffSchemas(base, current);
    setDiff(d);
    setMigration({
      forward: generateMigration(d, dialect, { rollback: false }),
      rollback: generateMigration(d, dialect, { rollback: true }),
    });
  };

  // Re-generate migration when dialect changes (keeps the diff).
  const onDialectChange = (d) => {
    setDialect(d);
    if (diff) setMigration({
      forward: generateMigration(diff, d, { rollback: false }),
      rollback: generateMigration(diff, d, { rollback: true }),
    });
  };

  const copy = (text) => { navigator.clipboard.writeText(text); toast('Copied to clipboard', 'success'); };
  const download = (text, name) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = name; a.click();
  };

  const renderDiff = () => {
    const items = [];
    diff.addedTables.forEach(e => items.push(
      <div key={`at-${e.table.id}`} className={styles.diffAdd}>+ TABLE {e.table.id} ({e.fields.length} fields)</div>));
    diff.removedTables.forEach(e => items.push(
      <div key={`rt-${e.table.id}`} className={styles.diffRem}>- TABLE {e.table.id}</div>));
    diff.changedTables.forEach(t => {
      t.addedFields.forEach(f => items.push(
        <div key={`af-${t.table.id}.${f.key}`} className={styles.diffAdd}>+ {t.table.id}.{f.key} ({f.dtype})</div>));
      t.removedFields.forEach(f => items.push(
        <div key={`rf-${t.table.id}.${f.key}`} className={styles.diffRem}>- {t.table.id}.{f.key}</div>));
      t.modifiedFields.forEach(m => items.push(
        <div key={`mf-${t.table.id}.${m.after.key}`} className={styles.diffMod}>
          ~ {t.table.id}.{m.after.key} — changed: {m.changed.join(', ')}
        </div>));
    });
    return items;
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-680px`} {...dialog} aria-label="Schema Diff & Migration">
      <h3 className={styles.title}>Schema Diff &amp; Migration</h3>

      {!diff ? (
        <>
          <p className={styles.desc}>
            Compare a previous schema (base) against the current schema, then generate migration SQL.
          </p>

          <label className={styles.label}>Base schema</label>
          <div className={styles.modeRow}>
            <button
              className={`${styles.modeBtn} ${baseSource === 'version' ? styles.modeBtnActive : ''}`}
              onClick={() => setBaseSource('version')}
              disabled={!versions.length}
            >Saved version {versions.length ? `(${versions.length})` : '(none)'}</button>
            <button
              className={`${styles.modeBtn} ${baseSource === 'paste' ? styles.modeBtnActive : ''}`}
              onClick={() => setBaseSource('paste')}
            >Paste JSON</button>
          </div>

          {baseSource === 'version' ? (
            <select className={styles.select} value={versionId} onChange={e => setVersionId(e.target.value)}>
              {versions.map(v => (
                <option key={v.id} value={v.id}>{v.id} — {new Date(v.timestamp).toLocaleString()}</option>
              ))}
            </select>
          ) : (
            <textarea
              className={styles.textarea} rows="8"
              placeholder='{ "measurements": [...], "rows": [...] }  or a bare rows array'
              value={pasteText} onChange={e => setPasteText(e.target.value)}
            />
          )}

          <label className={styles.label}>Target dialect</label>
          <select className={styles.select} value={dialect} onChange={e => setDialect(e.target.value)}>
            <option value="postgresql">PostgreSQL</option>
            <option value="mysql">MySQL</option>
            <option value="sqlite">SQLite</option>
            <option value="mssql">SQL Server</option>
          </select>

          <div className={styles.footer}>
            <button data-dialog-close className="btn" onClick={close}>Cancel</button>
            <button className="btn btn-b" onClick={compare}>Compare &amp; Generate</button>
          </div>
        </>
      ) : (
        <>
          <div className={styles.diffResults}>
            {diff.identical
              ? <div className={styles.validMsg}>Schemas are identical — no migration needed.</div>
              : renderDiff()}
          </div>
          <div className={[styles.desc, 'u-margin-top-8px'].filter(Boolean).join(' ')}>
            {diff.totalChanges} change(s): +{diff.addedTables.length} tables, -{diff.removedTables.length} tables,
            {' '}{diff.changedTables.length} altered
          </div>

          {!diff.identical && (
            <>
              <div className="u-display-flex u-align-items-center u-gap-8px u-margin-8px-0">
                <label className={[styles.label, 'u-margin-0'].filter(Boolean).join(' ')}>Dialect</label>
                <select className={[styles.select, 'u-margin-0 u-flex-1'].filter(Boolean).join(' ')}
                  value={dialect} onChange={e => onDialectChange(e.target.value)}>
                  <option value="postgresql">PostgreSQL</option>
                  <option value="mysql">MySQL</option>
                  <option value="sqlite">SQLite</option>
                  <option value="mssql">SQL Server</option>
                </select>
              </div>

              <div className={styles.lpLabel}>Forward migration</div>
              <pre className={[styles.lpPre, 'u-max-height-160px'].filter(Boolean).join(' ')}>{migration.forward}</pre>
              <div className="u-display-flex u-gap-8px u-margin-bottom-10px">
                <button className="btn" onClick={() => copy(migration.forward)}>Copy</button>
                <button className="btn" onClick={() => download(migration.forward, `migration_${dialect}.sql`)}>Download</button>
              </div>

              <div className={styles.lpLabel}>Rollback migration</div>
              <pre className={[styles.lpPre, 'u-max-height-120px'].filter(Boolean).join(' ')}>{migration.rollback}</pre>
              <div className="u-display-flex u-gap-8px">
                <button className="btn" onClick={() => copy(migration.rollback)}>Copy</button>
                <button className="btn" onClick={() => download(migration.rollback, `rollback_${dialect}.sql`)}>Download</button>
              </div>

              <div className={[styles.lpLabel, 'u-margin-top-10px'].filter(Boolean).join(' ')}>Migration tooling</div>
              <div className="u-display-flex u-gap-8px u-flex-wrap-wrap">
                <button className="btn" title="Versioned V/U SQL scripts" onClick={() => {
                  toFlyway(diff, dialect, { version: '1', description: 'schema_change' }).forEach(f => download(f.content, f.filename));
                  toast('Flyway V/U scripts downloaded', 'success');
                }}>Flyway</button>
                <button className="btn" title="Liquibase YAML changelog with rollback" onClick={() => {
                  const f = toLiquibaseYaml(diff, dialect, { changeSetId: '1' });
                  download(f.content, f.filename); toast('Liquibase YAML downloaded', 'success');
                }}>Liquibase YAML</button>
                <button className="btn" title="Liquibase XML changelog with rollback" onClick={() => {
                  const f = toLiquibaseXml(diff, dialect, { changeSetId: '1' });
                  download(f.content, f.filename); toast('Liquibase XML downloaded', 'success');
                }}>Liquibase XML</button>
              </div>
            </>
          )}

          <div className={styles.footer}>
            <button className="btn" onClick={() => { setDiff(null); setMigration(null); }}>Back</button>
            <button data-dialog-close className="btn" onClick={close}>Close</button>
          </div>
        </>
      )}
    </div>
  );
}

/* ================================================================ */
/*  4. RevEngModal: the one import window                            */
/* ================================================================ */

const IMPORT_LABEL = {
  conn: 'A saved connection', sql: 'SQL DDL', documents: 'JSON documents', elastic: 'Elasticsearch mapping', lineprotocol: 'InfluxDB line protocol',
  dbml: 'DBML', prisma: 'Prisma', jsonschema: 'JSON Schema', mermaid: 'Mermaid', graphql: 'GraphQL', protobuf: 'Protobuf', avro: 'Avro', quickdbd: 'QuickDBD', mwb: 'MySQL Workbench',
};
// Each text format's reader: (text, table name) -> { measurements, rows }.
const IMPORT_READER = {
  sql: (text) => flattenRelational(buildRelationalSchema(parseSqlDump(text))),
  documents: fromDocuments, elastic: fromElasticMapping, lineprotocol: fromLineProtocol,
  dbml: fromDBML, prisma: fromPrisma, jsonschema: fromJSONSchema, mermaid: fromMermaid, graphql: fromGraphQL, protobuf: fromProtobuf, avro: fromAvro, quickdbd: fromQuickDBD,
};

function RevEngModal({ close, measurements, setMeasurements, rows, setRows, SWATCHES, toast, showDesigner }) {
  const [fmt, setFmt] = useState('conn');
  const [text, setText] = useState('');
  const [name, setName] = useState('documents');
  const [conns, setConns] = useState(null); // null while they load
  const [connId, setConnId] = useState('');
  const [dbs, setDbs] = useState(null); // null while they load
  const [db, setDb] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null); // { error, diagnostics }, as the server answers it
  const conn = conns?.find((c) => String(c.id) === connId);
  const label = IMPORT_LABEL[fmt];

  // A database that answers after the window is closed must not change the model.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    api.getConnections().then((r) => setConns(r.connections || []), (err) => { setConns([]); setError({ error: err.message }); });
    return () => { open.current = false; };
  }, []);

  // A server can hold many databases, and the connection may name none.
  useEffect(() => {
    if (!connId) return;
    let alive = true;
    api.listDatabases(connId).catch(() => null).then((r) => {
      if (!alive) return;
      const list = (r?.success && r.databases) || [];
      setDbs(list);
      setDb(list.includes(r?.current) ? r.current : list.find((d) => !isSystemDatabase(d)) || list[0] || '');
    });
    return () => { alive = false; };
  }, [connId]);

  const addModel = (model, from) => {
    if (!model.measurements?.length) { toast(`No tables found in ${from}`, 'error'); return; }
    const next = mergeImport({ measurements, rows }, { ...model, desc: `Imported from ${from}` }, SWATCHES);
    setMeasurements(next.measurements); setRows(next.rows);
    toast(next.already
      ? `Imported ${next.added} column(s) from ${from}. ${next.already} already there, left as they are.`
      : `Imported ${next.tables} table(s) from ${from}, ${next.added} column(s)`, 'success');
    close();
    showDesigner(); // the tables are there, not among those of the open database
  };

  const importText = () => {
    if (!text.trim()) return;
    let model;
    try { model = IMPORT_READER[fmt](text, name.trim()); } catch (err) { setError({ error: err.message }); return; }
    addModel(model, label);
  };

  const importConnection = async () => {
    setBusy(true); setError(null);
    try {
      let raw = await api.introspectSchema(connId, db || undefined);
      // A big database can answer with only the names in some of its schemas.
      const names = raw.success && raw.partial ? pendingSchemas(raw, raw.schemas) : [];
      if (names.length) {
        const detail = await api.introspectSchema(connId, db || undefined, { schemas: names });
        raw = detail.success ? mergeDetail(raw, detail, names) : detail;
      }
      if (!open.current) return;
      if (raw.success) addModel(flattenRelational(buildRelationalSchema(raw, { engine: conn?.type })), conn?.name || label);
      else setError(raw);
    } catch (err) {
      setError({ error: err.message });
    } finally {
      setBusy(false);
    }
  };

  const readFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    if (fmt !== 'mwb') { setText(await file.text()); setName(file.name.replace(/\.[^.]*$/, '')); return; }
    // An .mwb is a binary ZIP, so it never reaches the text box.
    try {
      const model = await fromMwb(new Uint8Array(await file.arrayBuffer()));
      // Dropped foreign keys are reported before the success toast, so a partial
      // import never looks like a clean one.
      (model.warnings || []).slice(0, 3).forEach((w) => toast(w, 'error'));
      addModel(flattenRelational(model), label);
    } catch (err) { setError({ error: err.message }); }
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-600px`} {...dialog} aria-label="Import schema">
      <h3 className={styles.title}>Import schema</h3>
      <div className="u-display-flex u-gap-6px u-margin-bottom-8px u-flex-wrap-wrap">
        {Object.keys(IMPORT_LABEL).map((f) => (
          <button key={f} className={`btn ${fmt === f ? 'btn-primary' : ''}`} aria-pressed={fmt === f} onClick={() => { setFmt(f); setError(null); }}>{IMPORT_LABEL[f]}</button>
        ))}
      </div>
      <p className={styles.desc}>
        {fmt === 'conn' && <>Reads the tables, columns and links of any database that is saved in the Databases tab. The database is not changed.</>}
        {fmt === 'sql' && <>Paste <code>CREATE TABLE</code> (and <code>ALTER TABLE … ADD FOREIGN KEY</code>) statements. Primary keys, foreign keys and relationships are recovered — types like <code>numeric(10,2)</code> stay intact.</>}
        {fmt === 'documents' && <>Paste documents from MongoDB, CouchDB, Firestore, DynamoDB or a similar database: one, a list, or one on each line. Every field that is found becomes a column.</>}
        {fmt === 'elastic' && <>Paste the answer of <code>GET /_mapping</code>, or the body that creates an index. For Elasticsearch and OpenSearch.</>}
        {fmt === 'lineprotocol' && <>Paste lines such as <code>motor,line=1 speed=3.5</code>. Each measurement becomes a table with its time, tags and fields. For InfluxDB, QuestDB and others.</>}
        {fmt === 'dbml' && <>Paste <code>DBML</code> (dbdiagram.io markup) — <code>Table</code> blocks and <code>Ref:</code> lines populate the schema, including PKs and relationships.</>}
        {fmt === 'prisma' && <>Paste a <code>Prisma</code> schema — <code>model</code> blocks with fields, <code>@id</code>, <code>@unique</code> and <code>@relation</code> foreign keys are imported.</>}
        {fmt === 'jsonschema' && <>Paste a <code>JSON Schema</code> (with <code>$defs</code> per table, or a single object schema). Types and <code>required</code> become columns and NOT NULL flags.</>}
        {fmt === 'mermaid' && <>Paste a <code>Mermaid</code> <code>erDiagram</code> — entities become tables, and <code>||--o{'{'}</code> relationships become foreign keys.</>}
        {fmt === 'graphql' && <>Paste <code>GraphQL SDL</code> — each <code>type</code> becomes a table; object-typed fields become foreign keys, <code>!</code> means NOT NULL.</>}
        {fmt === 'protobuf' && <>Paste a <code>proto3</code> schema — each <code>message</code> becomes a table with its fields as columns.</>}
        {fmt === 'avro' && <>Paste an <code>Avro</code> schema (JSON) — each record becomes a table; <code>["null", T]</code> unions mark nullable columns.</>}
        {fmt === 'quickdbd' && <>Paste <code>QuickDBD</code> shorthand — a table name underlined by dashes, then <code>name type modifiers</code> lines; <code>PK</code>, <code>UNIQUE</code>, <code>default=</code> and <code>&gt;-</code> relationships are imported.</>}
        {fmt === 'mwb' && <>Choose a <code>MySQL Workbench</code> model (<code>.mwb</code>). Tables, column types (including <code>ENUM</code> members), primary keys and foreign keys are imported. Views, routines and the diagram layout are not. The import starts as soon as you pick the file.</>}
      </p>
      {fmt === 'conn' ? (
        <>
          <label className={styles.label} htmlFor="import-conn">Connection</label>
          <select id="import-conn" className={styles.select} value={connId} disabled={busy}
            onChange={(e) => { setConnId(e.target.value); setDbs(null); setDb(''); setError(null); }}>
            <option value="">{conns === null ? 'Loading connections…' : conns.length ? 'Choose a connection' : 'No saved connections'}</option>
            {(conns || []).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.type})</option>)}
          </select>
          {dbs?.length > 1 && (
            <>
              <label className={styles.label} htmlFor="import-db">Database</label>
              <select id="import-db" className={styles.select} value={db} disabled={busy} onChange={(e) => setDb(e.target.value)}>
                {dbs.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </>
          )}
        </>
      ) : (
        <>
          <label className={styles.label} htmlFor="import-file">Load from file</label>
          <div className={styles.fileInput}>
            <input id="import-file" key={fmt} type="file" accept={fmt === 'mwb' ? '.mwb' : undefined} onChange={readFile} />
          </div>
        </>
      )}
      {(fmt === 'documents' || fmt === 'elastic') && (
        <>
          <label className={styles.label} htmlFor="import-name">Table name</label>
          <input id="import-name" className={styles.input} value={name} onChange={(e) => setName(e.target.value)} />
        </>
      )}
      {fmt !== 'conn' && fmt !== 'mwb' && (
      <textarea
        className={styles.textarea} rows="12" aria-label={label}
        placeholder={{
          sql: 'CREATE TABLE motors (\n  id SERIAL PRIMARY KEY,\n  speed FLOAT NOT NULL\n);',
          documents: '{ "_id": 1, "name": "Pump", "speed": 3.5 }\n{ "_id": 2, "name": "Fan", "tags": ["a", "b"] }',
          elastic: '{\n  "motors": {\n    "mappings": {\n      "properties": { "speed": { "type": "float" } }\n    }\n  }\n}',
          lineprotocol: 'motor,line=1 speed=3.5,running=true 1700000000000000000',
          dbml: 'Table motors {\n  id int [pk]\n  speed float [not null]\n}',
          prisma: 'model Motor {\n  id    Int   @id\n  speed Float\n}',
          jsonschema: '{\n  "$defs": {\n    "motor": {\n      "type": "object",\n      "properties": { "id": {"type":"integer"} },\n      "required": ["id"]\n    }\n  }\n}',
          mermaid: 'erDiagram\n  motor {\n    int id PK\n    float speed\n  }',
          graphql: 'type Motor {\n  id: Int!\n  speed: Float\n}',
          protobuf: 'syntax = "proto3";\nmessage Motor {\n  int32 id = 1;\n  double speed = 2;\n}',
          avro: '{\n  "type": "record",\n  "name": "motor",\n  "fields": [{ "name": "id", "type": "int" }]\n}',
          quickdbd: 'motors\n----\nid int PK AUTOINCREMENT\nspeed float\nplant_id int FK >- plants.id',
        }[fmt]}
        value={text} onChange={e => setText(e.target.value)}
      />
      )}
      {error && <Diagnostics diagnostics={error.diagnostics} message={error.error || 'Could not read the schema'} />}
      <div className={styles.footer}>
        <button data-dialog-close className="btn" onClick={close}>Cancel</button>
        {fmt === 'conn' && (
          <button className="btn btn-primary" disabled={!conn || dbs === null || busy} onClick={importConnection}>{busy ? 'Importing…' : 'Import'}</button>
        )}
        {fmt !== 'conn' && fmt !== 'mwb' && (
          <button className="btn btn-primary" disabled={!text.trim()} onClick={importText}>Import {label}</button>
        )}
      </div>
    </div>
  );
}

/* ================================================================ */
/*  5. LineProtocolModal  (NEW)                                      */
/* ================================================================ */

function LineProtocolModal({ close, measurements, rows, config, toast }) {
  /* placeholder timestamp, captured once per modal open (lazy init keeps render pure) */
  const [ts] = useState(() => `${Date.now()}000000`);
  const buildLP = (m) => {
    const mRows = rows.filter(r => r.sub === m.id && r.key);
    if (mRows.length === 0) return null;

    /* base tags from config.tags with realistic example values */
    const TAG_EXAMPLES = { plc_ip: '192.168.3.120', plc_port: '4000' };
    const baseTags = (config.tags || '')
      .split(',')
      .map(t => t.trim())
      .filter(Boolean)
      .map(t => `${t}=${TAG_EXAMPLES[t] || 'val'}`)
      .join(',');

    /* separate tag fields from value fields */
    const tagFields = mRows.filter(r => r.tag);
    const valueFields = mRows.filter(r => !r.tag);

    /* build tags section: baseTags + schema-level tag fields */
    let tagSection = baseTags;
    tagFields.forEach(f => {
      tagSection += (tagSection ? ',' : '') + `${f.key}=tag_val`;
    });

    /* build fields section */
    const fieldParts = valueFields.map(f => {
      if (f.itype === 'float') return `${f.key}=0.0`;
      return `${f.key}=0i`;
    });
    const fieldsSection = fieldParts.join(',');

    if (!fieldsSection) return null;

    const tagStr = tagSection ? `,${tagSection}` : '';
    // Use backslash continuation format for readability
    return `${m.id}${tagStr} \\\n  ${fieldParts.join(',\\\n  ')} \\\n  ${ts}`;
  };

  const lpEntries = measurements.map(m => ({ m, lp: buildLP(m) })).filter(e => e.lp);

  const copyOne = (text) => {
    navigator.clipboard.writeText(text);
    toast('Copied to clipboard', 'success');
  };

  const copyAll = () => {
    const all = lpEntries.map(e => e.lp).join('\n');
    navigator.clipboard.writeText(all);
    toast('All LP lines copied', 'success');
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-680px`} {...dialog} aria-label="InfluxDB Line Protocol Preview">
      <h3 className={styles.title}>InfluxDB Line Protocol Preview</h3>
      <p className={styles.desc}>
        Sample line-protocol strings generated from the current schema. Tag values and field
        values are placeholders.
      </p>

      <div className="u-max-height-50vh u-overflow-y-auto">
        {lpEntries.length === 0 && (
          <div className={styles.validMsg}>No measurements with fields to preview.</div>
        )}

        {lpEntries.map(({ m, lp }) => (
          <div key={m.id} className={styles.lpBlock}>
            <div className={styles.lpLabel}>{m.label}</div>
            <pre className={styles.lpPre}>{lp}</pre>
            <button className={styles.lpCopyBtn} onClick={() => copyOne(lp)}>Copy</button>
          </div>
        ))}
      </div>

      <div className={styles.footer}>
        {lpEntries.length > 0 && (
          <button className="btn btn-b" onClick={copyAll}>Copy All</button>
        )}
        <button data-dialog-close className="btn" onClick={close}>Close</button>
      </div>
    </div>
  );
}

/* ================================================================ */
/*  6. ShortcutsModal  (keyboard reference)                          */
/* ================================================================ */

// ShortcutsModal lives in its own file: it is rendered from the live keymap
// and is where shortcuts are remapped.

/* ================================================================ */
/*  7. ConfirmModal  (generic confirm dialog)                        */
/* ================================================================ */

function ConfirmModal({ close }) {
  const msg = handoff.confirm?.message || 'Are you sure?';
  const cb = handoff.confirm?.onConfirm;

  const handleConfirm = () => {
    if (cb) cb();
    handoff.confirm = null;
    close();
  };

  const handleCancel = () => {
    handoff.confirm = null;
    close();
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-380px`} {...dialog} aria-label="Confirm">
      <h3 className={styles.title}>Confirm</h3>
      <p className={[styles.desc, 'u-font-size-13px u-color-text-main'].filter(Boolean).join(' ')}>{msg}</p>
      <div className={styles.footer}>
        <button data-dialog-close className="btn" onClick={handleCancel}>Cancel</button>
        <button className={`btn ${styles.btnDanger}`} onClick={handleConfirm}>Yes</button>
      </div>
    </div>
  );
}

/* ================================================================ */
/*  8. MeasurementModal                                              */
/* ================================================================ */

function MeasurementModal({
  close, measurements, SWATCHES, toast,
  addMeasurement, updateMeasurement, deleteMeasurement, duplicateMeasurement,
  setActiveModal, mode
}) {
  /* For edit mode, read the measurement id from the window global set by Sidebar */
  const editId = mode === 'edit' ? handoff.editMeasurementId : null;
  const existing = mode === 'edit' ? measurements.find(m => m.id === editId) : null;

  const [id, setId] = useState(existing ? existing.id : '');
  const [label, setLabel] = useState(existing ? existing.label : '');
  const [regStart, setRegStart] = useState(existing ? (existing.regStart || '') : '');
  const [regEnd, setRegEnd] = useState(existing ? (existing.regEnd || '') : '');
  const [color, setColor] = useState(existing ? existing.color : SWATCHES[measurements.length % SWATCHES.length]);
  const [objType, setObjType] = useState(existing ? (existing.objType || 'table') : 'table');
  const [viewSql, setViewSql] = useState(existing ? (existing.viewSql || '') : '');

  const isViewLike = objType === 'view' || objType === 'matview';
  const isRoutine = objType === 'procedure' || objType === 'function' || objType === 'trigger';
  const isDefObj = isViewLike || isRoutine;

  const handleSave = () => {
    if (isDefObj && !viewSql.trim()) {
      toast(isViewLike ? 'A view requires a SELECT definition' : `A ${objType} requires a definition body`, 'error');
      return;
    }
    if (mode === 'new') {
      const cleanId = id.toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (!cleanId) {
        toast('ID is required', 'error');
        return;
      }
      if (measurements.some(m => m.id === cleanId)) {
        toast('A measurement with this ID already exists', 'error');
        return;
      }
      addMeasurement({ id: cleanId, label: label || cleanId, regStart, regEnd, color, objType, viewSql: isDefObj ? viewSql : '' });
      toast(`${isDefObj ? objType : 'Measurement'} "${label || cleanId}" added`, 'success');
    } else {
      if (!existing) return;
      updateMeasurement(editId, { label, regStart, regEnd, color, objType, viewSql: isDefObj ? viewSql : '' });
      toast(`"${label}" updated`, 'success');
    }
    close();
  };

  const handleDelete = () => {
    if (!existing) return;
    handoff.confirm = {
      message: `Delete measurement "${existing.label}" and all its fields?`,
      onConfirm: () => {
        deleteMeasurement(editId);
        toast(`Measurement "${existing.label}" deleted`, 'info');
      },
    };
    close();
    setTimeout(() => setActiveModal('confirm'), 10);
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-420px`} {...dialog} aria-label={mode === 'new' ? 'New Measurement' : 'Edit Measurement'}>
      <h3 className={styles.title}>{mode === 'new' ? 'New Measurement' : 'Edit Measurement'}</h3>

      <label className={styles.label}>ID</label>
      <input
        className={styles.input}
        value={id} onChange={e => setId(e.target.value)}
        disabled={mode === 'edit'}
        placeholder="e.g. plc_temperature"
      />

      <label className={styles.label}>Label</label>
      <input
        className={styles.input}
        value={label} onChange={e => setLabel(e.target.value)}
        placeholder="Human-readable name"
      />

      <label className={styles.label}>Object Type</label>
      <select className={styles.input} value={objType} onChange={e => setObjType(e.target.value)}>
        <option value="table">Table</option>
        <option value="view">View</option>
        <option value="matview">Materialized View</option>
        <option value="procedure">Stored Procedure</option>
        <option value="function">Function</option>
        <option value="trigger">Trigger</option>
      </select>

      {isDefObj && (
        <>
          <label className={styles.label}>
            {isViewLike ? 'View Definition (SELECT)' : `${objType.charAt(0).toUpperCase() + objType.slice(1)} Definition (DDL)`}
          </label>
          <textarea
            className={[styles.input, 'u-min-height-100px u-font-family-monospace u-font-size-12px u-resize-vertical'].filter(Boolean).join(' ')}
            value={viewSql} onChange={e => setViewSql(e.target.value)}
            placeholder={isViewLike
              ? 'SELECT col1, col2 FROM other_table WHERE ...'
              : (objType === 'trigger'
                  ? "CREATE TRIGGER trg_name AFTER INSERT ON tbl FOR EACH ROW\nBEGIN\n  ...\nEND"
                  : `CREATE ${objType.toUpperCase()} ${id || 'name'}(...) ...`)}
          />
          <div className="u-font-size-11px u-color-text-dim u-margin-top-neg-4px u-margin-bottom-4px">
            {isViewLike
              ? "Columns you add below document the view's output; the SELECT above is emitted as the definition."
              : 'Author the full statement — it is emitted verbatim in exports/migrations (dialect-specific).'}
          </div>
        </>
      )}

      <label className={styles.label}>Register Start</label>
      <input
        className={styles.input}
        value={regStart} onChange={e => setRegStart(e.target.value)}
        placeholder="e.g. D3100"
      />

      <label className={styles.label}>Register End</label>
      <input
        className={styles.input}
        value={regEnd} onChange={e => setRegEnd(e.target.value)}
        placeholder="e.g. D3120"
      />

      <label className={styles.label}>Color</label>
      <div className={styles.swatchGrid}>
        {SWATCHES.map(sw => (
          <div
            key={sw}
            className={`${styles.swatch} ${color === sw ? styles.swatchSelected : ''}`}
            style={{ background: sw }}
            onClick={() => setColor(sw)}
          />
        ))}
      </div>

      <div className={styles.footer}>
        {mode === 'edit' && (
          <button className={`btn ${styles.btnDanger} u-margin-right-auto`} onClick={handleDelete}>
            Delete
          </button>
        )}
        {mode === 'edit' && duplicateMeasurement && (
          <button className="btn" onClick={() => { duplicateMeasurement(editId); toast(`Duplicated "${existing?.label || editId}"`, 'success'); close(); }}>
            Duplicate
          </button>
        )}
        <button data-dialog-close className="btn" onClick={close}>Cancel</button>
        <button className="btn btn-g" onClick={handleSave}>Save</button>
      </div>
    </div>
  );
}

/* ================================================================ */
/*  9. ConfigModal                                                   */
/* ================================================================ */

function ConfigModal({ close, config, setConfig, toast }) {
  const [bucket, setBucket] = useState(config.bucket || '');
  const [org, setOrg] = useState(config.org || '');
  const [tags, setTags] = useState(config.tags || '');

  const handleSave = () => {
    setConfig({ ...config, bucket, org, tags });
    toast('Configuration saved', 'success');
    close();
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-420px`} {...dialog} aria-label="InfluxDB Configuration">
      <h3 className={styles.title}>InfluxDB Configuration</h3>

      <label className={styles.label}>Bucket</label>
      <input className={styles.input} value={bucket} onChange={e => setBucket(e.target.value)} placeholder="plc" />

      <label className={styles.label}>Organisation</label>
      <input className={styles.input} value={org} onChange={e => setOrg(e.target.value)} placeholder="blackbox" />

      <label className={styles.label}>Tags (comma-separated)</label>
      <input className={styles.input} value={tags} onChange={e => setTags(e.target.value)} placeholder="plc_ip,plc_port" />

      <div className={styles.footer}>
        <button data-dialog-close className="btn" onClick={close}>Cancel</button>
        <button className="btn btn-g" onClick={handleSave}>Save</button>
      </div>
    </div>
  );
}

/* ================================================================ */
/*  10. ImportModal  — handles both CSV and JSON                    */
/* ================================================================ */

function ImportModal({ close, setMeasurements, setRows, setConfig, SWATCHES, toast, importType }) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState('append'); // 'append' or 'replace'
  const fileRef = useRef(null);

  const handleFile = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => setText(ev.target.result);
    reader.readAsText(file);
  };

  const doImport = () => {
    if (!text.trim()) {
      toast('No data to import', 'error');
      return;
    }

    try {
      if (importType === 'json') {
        importJSON(text);
      } else {
        importCSV(text);
      }
    } catch (err) {
      toast('Import error: ' + err.message, 'error');
    }
  };

  /* ---- JSON import ---- */
  const importJSON = (raw) => {
    const data = JSON.parse(raw);

    /* Support two formats:
       1) { measurements: [...], rows: [...] }  — full export
       2) [ { sub, key, ... }, ... ]             — rows-only export  */

    let importedMeasurements = [];
    let importedRows = [];

    if (data.measurements && Array.isArray(data.measurements)) {
      importedMeasurements = data.measurements;
      importedRows = data.rows || data.fields || [];
      // Restore config if present (matching HTML v2 behavior)
      if (data.config && mode === 'replace') {
        setConfig(prev => ({ ...prev, ...data.config }));
      }
    } else if (Array.isArray(data)) {
      importedRows = data;
      /* derive measurements from subs */
      const subs = [...new Set(data.map(r => r.sub).filter(Boolean))];
      importedMeasurements = subs.map((s, i) => ({
        id: s,
        label: s.charAt(0).toUpperCase() + s.slice(1),
        regStart: '?', regEnd: '?',
        color: SWATCHES[i % SWATCHES.length]
      }));
    } else {
      throw new Error('Unrecognized JSON structure');
    }

    // A minimal export holds only sub and key, and every screen expects a
    // register and a type, so missing values get the CSV import's defaults.
    applyImport(importedMeasurements, importedRows.map(r => ({
      id: genRowId(), reg: '?', off: '', dtype: 'u16', itype: 'integer', w: '1W', desc: '',
      pk: false, fk: '', nn: false, uq: false, def: '', tag: false, ai: false, chk: '', ...r,
    })));
    toast(`Imported ${importedRows.length} fields from JSON`, 'success');
    close();
  };

  /* ---- CSV import ---- */
  const importCSV = (raw) => {
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) throw new Error('CSV needs a header row and at least one data row');

    const header = lines[0].split(',').map(h => h.trim().toLowerCase());
    const importedRows = [];
    const measSet = new Set();

    for (let i = 1; i < lines.length; i++) {
      if (lines[i].startsWith('#')) continue; // skip comment lines
      const vals = lines[i].split(',').map(v => v.trim());
      const obj = {};
      header.forEach((h, idx) => { obj[h] = vals[idx] || ''; });

      /* map CSV columns to our schema row shape */
      const row = {
        id: genRowId(),
        sub: obj.sub || obj.measurement || obj.table || 'unknown',
        reg: obj.reg || obj.register || '?',
        off: obj.off || obj.offset || '',
        key: obj.key || obj.field || obj.name || '',
        dtype: obj.dtype || obj.data_type || 'u16',
        itype: obj.itype || obj.influx_type || 'integer',
        w: obj.w || obj.width || '1W',
        desc: obj.desc || obj.description || '',
        pk: obj.pk === 'true' || obj.pk === '1',
        nn: obj.nn === 'true' || obj.nn === '1',
        uq: obj.uq === 'true' || obj.uq === '1',
        tag: obj.tag === 'true' || obj.tag === '1',
        ai: obj.ai === 'true' || obj.ai === '1',
        chk: obj.chk || '',
        def: obj.def || obj.default || '',
        fk: obj.fk || ''
      };
      if (row.key) {
        importedRows.push(row);
        measSet.add(row.sub);
      }
    }

    const importedMeasurements = [...measSet].map((s, i) => ({
      id: s,
      label: s.charAt(0).toUpperCase() + s.slice(1),
      regStart: '?', regEnd: '?',
      color: SWATCHES[i % SWATCHES.length]
    }));

    applyImport(importedMeasurements, importedRows);
    toast(`Imported ${importedRows.length} fields from CSV`, 'success');
    close();
  };

  /* ---- shared apply logic ---- */
  const applyImport = (importedMeas, importedRows) => {
    if (mode === 'replace') {
      setMeasurements(importedMeas);
      setRows(importedRows);
    } else {
      /* append — merge measurements (skip duplicates), concat rows */
      setMeasurements(prev => {
        const existing = new Set(prev.map(m => m.id));
        const toAdd = importedMeas.filter(m => !existing.has(m.id));
        return [...prev, ...toAdd];
      });
      setRows(prev => [...prev, ...importedRows]);
    }
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-560px`} {...dialog} aria-label={`Import ${importType === 'json' ? 'JSON' : 'CSV'}`}>
      <h3 className={styles.title}>Import {importType === 'json' ? 'JSON' : 'CSV'}</h3>

      <label className={styles.label}>Mode</label>
      <div className={styles.modeRow}>
        <button
          className={`${styles.modeBtn} ${mode === 'append' ? styles.modeBtnActive : ''}`}
          onClick={() => setMode('append')}
        >
          Append (add to existing)
        </button>
        <button
          className={`${styles.modeBtn} ${mode === 'replace' ? styles.modeBtnActive : ''}`}
          onClick={() => setMode('replace')}
        >
          Replace (clear &amp; replace)
        </button>
      </div>

      <label className={styles.label}>Load from file</label>
      <div className={styles.fileInput}>
        <input
          type="file"
          accept={importType === 'json' ? '.json' : '.csv,.txt'}
          ref={fileRef}
          onChange={handleFile}
        />
      </div>

      <label className={styles.label}>Or paste data below</label>
      <textarea
        className={styles.textarea}
        rows="10"
        placeholder={importType === 'json'
          ? '{\n  "measurements": [...],\n  "rows": [...]\n}'
          : 'sub,key,reg,off,dtype,itype,w,desc,pk,nn,uq,tag,ai,chk,def,fk\nplc_heartbeat,heartbeat_counter,D3100,,u16,integer,1W,Counter,false,true,...'}
        value={text} onChange={e => setText(e.target.value)}
      />

      <div className={styles.footer}>
        <button data-dialog-close className="btn" onClick={close}>Cancel</button>
        <button className="btn btn-g" onClick={doImport}>Import</button>
      </div>
    </div>
  );
}

/* ================================================================ */
/*  11. ImportSchemaModal  — import from live database               */
/* ================================================================ */

function ImportSchemaModal({ close, setMeasurements, setRows, toast }) {
  const [mode, setMode] = useState('append');
  const imported = handoff.importedSchema;
  if (!imported) {
    return (
      <div className={`${styles.modal} anime-popup u-width-420px`} {...dialog} aria-label="Import Schema">
        <h3 className={styles.title}>Import Schema</h3>
        <p className={[styles.desc, 'u-font-size-13px'].filter(Boolean).join(' ')}>No schema data available. Please introspect a database first.</p>
        <div className={styles.footer}>
          <button data-dialog-close className="btn" onClick={close}>Close</button>
        </div>
      </div>
    );
  }

  const handleImport = () => {
    if (mode === 'replace') {
      setMeasurements(imported.measurements);
      setRows(imported.rows);
    } else {
      setMeasurements(prev => {
        const existing = new Set(prev.map(m => m.id));
        const toAdd = imported.measurements.filter(m => !existing.has(m.id));
        return [...prev, ...toAdd];
      });
      setRows(prev => [...prev, ...imported.rows]);
    }
    toast(`Imported ${imported.rows.length} fields from database`, 'success');
    handoff.importedSchema = null;
    close();
  };

  return (
    <div className={`${styles.modal} anime-popup u-width-520px`} {...dialog} aria-label="Import Schema from Database">
      <h3 className={styles.title}>Import Schema from Database</h3>
      <p className={styles.desc}>
        Ready to import <strong>{imported.measurements.length} tables</strong> with <strong>{imported.rows.length} fields</strong>.
      </p>

      <label className={styles.label}>Mode</label>
      <div className={styles.modeRow}>
        <button
          className={`${styles.modeBtn} ${mode === 'append' ? styles.modeBtnActive : ''}`}
          onClick={() => setMode('append')}
        >Append (add to existing)</button>
        <button
          className={`${styles.modeBtn} ${mode === 'replace' ? styles.modeBtnActive : ''}`}
          onClick={() => setMode('replace')}
        >Replace (clear &amp; replace)</button>
      </div>

      <div className="u-max-height-30vh u-overflow-y-auto u-margin-12px-0 u-font-size-12px">
        {imported.measurements.map(m => (
          <div key={m.id} className="u-display-flex u-align-items-center u-gap-8px u-padding-4px-0 u-border-bottom-1px-solid-x1e293b">
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: m.color, flexShrink: 0 }} />
            <span className="u-color-text-main">{m.label}</span>
            <span className="u-color-text-dim u-margin-left-auto">
              {imported.rows.filter(r => r.sub === m.id).length} fields
            </span>
          </div>
        ))}
      </div>

      <div className={styles.footer}>
        <button data-dialog-close className="btn" onClick={() => { handoff.importedSchema = null; close(); }}>Cancel</button>
        <button className="btn btn-g" onClick={handleImport}>Import</button>
      </div>
    </div>
  );
}
