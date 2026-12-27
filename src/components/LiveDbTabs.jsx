// Info + Commands for the DATABASE lane — the live-schema counterparts of the
// PLC editor's tabs, so both lanes have the same structure.
//
// Info reads the introspected model directly. Commands exports from it: the
// SQL/docs/dump generators consume the relational model natively, and every
// other format goes through relationalToModel(), which carries real SQL types
// so a live database exports honest types instead of PLC registers.
import React, { useMemo, useState } from 'react';
import {
  Activity, BookOpen, Code2, Database, FileJson, FileText, Network, Server, Share2, Workflow, KeyRound,
} from 'lucide-react';
import styles from './TableEditorTabs.module.css';
import { schemaToSQL } from '../utils/ddlGenerate';
import { downloadDbDocs } from '../utils/dbDocsGenerate';
import { downloadSqlDump } from '../utils/sqlDumpExport';
import { relationalToModel } from '../utils/formats/fromRelational';
import { isSystemSchema } from '../utils/relationalModel';
// The barrel exports download-WRAPPERS (exportPrisma…); the pure generators
// live in the sibling modules, which is what we need here since these views
// name their own files.
import { toDBML } from '../utils/formats/dbml';
import { toMermaidERD, toPlantUML } from '../utils/formats/erdText';
import { toPrisma, toTypeScript, toSQLAlchemy, toDjango } from '../utils/formats/ormModels';
import { toJSONSchema, toOpenAPISchemas } from '../utils/formats/jsonSchema';
import { toGraphQL, toZod, toDrizzle } from '../utils/formats/webCodegen';
import { toPydantic, toJavaJPA, toGoGORM } from '../utils/formats/backendModels';
import { toAvro, toProtobuf, toMarkdownDict } from '../utils/formats/dataFormats';
import { toSequelize, toTypeORM, toKnexMigration } from '../utils/formats/nodeOrms';
import { toEFCore, toActiveRecord, toEcto, toAlembic } from '../utils/formats/polyglotOrms';
// The non-relational engines and the diagram renderers only ever existed on the
// PLC side, even though relationalToModel() feeds them a live schema just as
// well. These self-download and return {success}|{error} instead of text.
import {
  exportClickHouse, exportMongo, exportCypher, exportRedis, exportCQL, exportVector,
} from '../utils/exportUtils';
import { exportSVGFile, exportDiagramPDF } from '../utils/diagramExport';
import { DIAGRAM_FONTS } from '../utils/diagramPrint';
import { loadPrefs, setPref } from '../utils/appPrefs';

const userSchemas = (model) => (model?.schemas || []).filter((s) => !isSystemSchema(s.name));
const allTables = (model) => userSchemas(model).flatMap((s) => s.tables || []);
const allViews = (model) => userSchemas(model).flatMap((s) => s.views || []);

function download(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime || 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ───────────────────────────── Info ───────────────────────────── */

// Module scope: defining this inside the view would create a new component type
// on every render (react-hooks/static-components) and remount each tile.
function Stat({ label, value }) {
  return (
    <div className={styles.infoStat}>
      <div className={styles.infoStatValue}>{value}</div>
      <div className={styles.infoStatLabel}>{label}</div>
    </div>
  );
}

export function LiveInfoView({ model, connection }) {
  const s = useMemo(() => {
    const tables = allTables(model);
    const cols = tables.flatMap((t) => t.columns || []);
    const types = {};
    cols.forEach((c) => {
      const k = String(c.type || c.rawType || '?').replace(/\(.*/, '').toLowerCase();
      types[k] = (types[k] || 0) + 1;
    });
    const known = tables.filter((t) => typeof t.rowCount === 'number');
    return {
      schemas: userSchemas(model).length,
      tables: tables.length,
      views: allViews(model).length,
      columns: cols.length,
      pk: cols.filter((c) => c.isPk).length,
      fk: tables.reduce((n, t) => n + (t.foreignKeys || []).length, 0),
      idx: tables.reduce((n, t) => n + (t.indexes || []).length, 0),
      nullable: cols.filter((c) => c.nullable !== false).length,
      // A unique column is one named by a UNIQUE constraint. The per-column
      // isUnique flag is only set by some drivers (SQLite reports the constraint
      // instead), so counting the flag alone always read 0 there.
      unique: (() => {
        const named = new Set();
        tables.forEach((t) => (t.uniques || []).forEach((u) => (u.columns || [])
          .forEach((c) => named.add(`${t.schema}.${t.name}.${c}`))));
        cols.forEach(() => {});
        return tables.reduce((n, t) => n + (t.columns || []).filter((c) =>
          c.isUnique || named.has(`${t.schema}.${t.name}.${c.name}`)).length, 0);
      })(),
      auto: cols.filter((c) => c.isAutoIncrement || c.isIdentity).length,
      totalRows: known.reduce((n, t) => n + t.rowCount, 0),
      rowsKnown: known.length,
      noPk: tables.filter((t) => !(t.columns || []).some((c) => c.isPk)).map((t) => t.name),
      biggest: [...known].sort((a, b) => b.rowCount - a.rowCount).slice(0, 5),
      widest: [...tables].sort((a, b) => (b.columns || []).length - (a.columns || []).length).slice(0, 5),
      types: Object.entries(types).sort((a, b) => b[1] - a[1]).slice(0, 10),
      // The PLC lane's Info tab leads with a metadata card, a DDL preview and a
      // type-distribution bar chart. The same three answer the same questions
      // about a real database, so they are built here too.
      checks: tables.reduce((n, t) => n + (t.checks || []).length, 0),
      notNull: cols.filter((c) => c.nullable === false).length,
      largest: [...tables].sort((a, b) => (b.columns || []).length - (a.columns || []).length)[0] || null,
      tableList: tables,
      allTypes: Object.entries(types).sort((a, b) => b[1] - a[1]),
    };
  }, [model]);

  // A first look at the schema as SQL, capped so the card stays a preview.
  const ddlPreview = useMemo(() => {
    const t = s.largest;
    if (!t) return '-- No tables in this database.';
    const cols = (t.columns || []).slice(0, 6).map((c) => {
      const type = String(c.type || c.rawType || 'text').toUpperCase();
      return `    ${c.name} ${type}${c.nullable === false ? ' NOT NULL' : ''}${c.isPk ? ' PRIMARY KEY' : ''}`;
    });
    const more = (t.columns || []).length - cols.length;
    return [
      `-- DDL preview for ${t.schema ? `${t.schema}.` : ''}${t.name}`,
      `CREATE TABLE ${t.name} (`,
      cols.join(',\n') + (more > 0 ? `,\n    -- … and ${more} more column${more === 1 ? '' : 's'}` : ''),
      ');',
    ].join('\n');
  }, [s]);

  // Share of columns per type, biggest first — the four that matter, as bars.
  const typeDist = useMemo(() => {
    const palette = ['#3b82f6', '#f59e0b', '#8b5cf6', '#10b981', '#ec4899'];
    return s.allTypes.slice(0, 5).map(([label, count], i) => ({
      label,
      count,
      pct: s.columns ? Math.round((count / s.columns) * 100) : 0,
      color: palette[i % palette.length],
    }));
  }, [s]);

  return (
    <div className={styles.tabContent}>
      <div className={styles.infoHeader}>
        <Database size={18} /> {connection?.name}{connection?.database ? ` · ${connection.database}` : ''}
      </div>

      {/* The PLC lane's card layout, over live SQL metadata. The tiles and
          tables below stay as they were — this adds the overview, it does not
          replace it. */}
      <div className={styles.infoGrid}>
        <div className={styles.infoSection}>
          <h2 className={styles.infoTitle}>Schema Metadata: {connection?.database || connection?.name || 'database'}</h2>

          <div className={styles.statRow}>
            <span className={styles.statLabel}>Total Columns</span>
            <span className={styles.statValue}>{s.columns}</span>
          </div>
          {s.largest && (
            <div className={styles.statRow}>
              <span className={styles.statLabel}>Largest Table</span>
              <span className={styles.statValue}>{s.largest.name} ({(s.largest.columns || []).length})</span>
            </div>
          )}
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Tables / Views</span>
            <span className={styles.statValue}>{s.tables} / {s.views}</span>
          </div>

          <div style={{ marginTop: 16, marginBottom: 4 }}>
            {typeDist.map((t) => (
              <div key={t.label} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, fontSize: 12 }}>
                <span style={{ width: 90, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.label}</span>
                <div style={{ flex: 1, height: 16, background: 'var(--snippet-bg)', borderRadius: 8, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${t.pct}%`, background: t.color, borderRadius: 8, transition: 'width 0.5s ease' }} />
                </div>
                <span style={{ width: 62, textAlign: 'right', color: 'var(--text-main)', fontFamily: "'Fira Code', monospace", fontSize: 11 }}>
                  {t.count} ({t.pct}%)
                </span>
              </div>
            ))}
          </div>

          <h2 className={styles.infoTitle} style={{ marginTop: 20 }}>Constraints</h2>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Primary Keys (PK)</span>
            <span className={styles.statValue}>{s.pk}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Foreign Keys (FK)</span>
            <span className={styles.statValue}>{s.fk}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Not Null (NN)</span>
            <span className={styles.statValue}>{s.notNull}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Unique (UQ)</span>
            <span className={styles.statValue}>{s.unique}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Auto-Increment (AI)</span>
            <span className={styles.statValue}>{s.auto}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Check Constraints</span>
            <span className={styles.statValue}>{s.checks}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Indexes</span>
            <span className={styles.statValue}>{s.idx}</span>
          </div>
        </div>

        <div className={styles.infoSection}>
          <h2 className={styles.infoTitle}>Code Preview (SQL)</h2>
          <pre className={styles.codePreview}>{ddlPreview}</pre>

          <h2 className={styles.infoTitle} style={{ marginTop: 20 }}>Type Distribution</h2>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.7 }}>
            {typeDist.map((t) => (
              <div key={t.label}>{t.label}: {t.count} column{t.count === 1 ? '' : 's'} ({t.pct}%)</div>
            ))}
          </div>

          <h2 className={styles.infoTitle} style={{ marginTop: 20 }}>Tables Overview</h2>
          <div className={styles.overviewList}>
            {s.tableList.slice(0, 12).map((t) => (
              <div key={`${t.schema}.${t.name}`} className={styles.overviewRow}>
                <span className={styles.overviewName}>{t.name}</span>
                <span className={styles.overviewCount}>{(t.columns || []).length} columns</span>
              </div>
            ))}
            {s.tableList.length > 12 && (
              <div className={styles.overviewMore}>… and {s.tableList.length - 12} more</div>
            )}
          </div>
        </div>
      </div>

      <div className={styles.statGrid}>
        <Stat label="Schemas" value={s.schemas} />
        <Stat label="Tables" value={s.tables} />
        <Stat label="Views" value={s.views} />
        <Stat label="Columns" value={s.columns} />
        <Stat label="Primary keys" value={s.pk} />
        <Stat label="Foreign keys" value={s.fk} />
        <Stat label="Indexes" value={s.idx} />
        <Stat label="Unique cols" value={s.unique} />
        <Stat label="Nullable cols" value={s.nullable} />
        <Stat label="Auto-increment" value={s.auto} />
        {s.rowsKnown > 0 && <Stat label="Rows (known)" value={s.totalRows.toLocaleString()} />}
      </div>

      {s.biggest.length > 0 && (
        <>
          <div className={styles.infoSectionTitle}>Largest tables by row count</div>
          <table className={styles.guideTable}>
            <thead><tr><th>Table</th><th>Rows</th><th>Columns</th></tr></thead>
            <tbody>
              {s.biggest.map((t) => (
                <tr key={t.name}>
                  <td>{t.name}</td>
                  <td>{t.rowCount.toLocaleString()}</td>
                  <td>{(t.columns || []).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <div className={styles.infoSectionTitle}>Widest tables by column count</div>
      <table className={styles.guideTable}>
        <thead><tr><th>Table</th><th>Columns</th><th>Foreign keys</th></tr></thead>
        <tbody>
          {s.widest.map((t) => (
            <tr key={t.name}>
              <td>{t.name}</td>
              <td>{(t.columns || []).length}</td>
              <td>{(t.foreignKeys || []).length}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className={styles.infoSectionTitle}>Most common column types</div>
      <table className={styles.guideTable}>
        <thead><tr><th>Type</th><th>Columns</th></tr></thead>
        <tbody>
          {s.types.map(([t, n]) => <tr key={t}><td><code>{t}</code></td><td>{n}</td></tr>)}
        </tbody>
      </table>

      {s.noPk.length > 0 && (
        <>
          <div className={styles.infoSectionTitle}>
            <KeyRound size={14} /> Tables without a primary key ({s.noPk.length})
          </div>
          <p className={styles.guideText}>
            Rows in these tables cannot be edited individually in the data grid, and
            replication tools often skip them.
          </p>
          <div className={styles.infoChips}>
            {s.noPk.map((n) => <span key={n} className={styles.infoChip}>{n}</span>)}
          </div>
        </>
      )}
    </div>
  );
}

/* ─────────────────────────── Commands ─────────────────────────── */

export function LiveCommandsView({ model, connection, toast }) {
  const engine = String(connection?.type || 'postgresql').toLowerCase();
  const base = String(connection?.database || connection?.name || 'schema').replace(/[^\w.-]/g, '_');
  const plc = useMemo(() => relationalToModel(model), [model]);

  const guard = (label, fn) => {
    try {
      fn();
      toast?.(`${label} exported`, 'success');
    } catch (e) {
      toast?.(`${label} failed: ${e.message}`, 'error');
    }
  };
  const fmt = (label, file, fn, mime) =>
    guard(label, () => download(file, fn(plc.measurements, plc.rows, {}), mime));
  // Same model, but the exporter writes the file itself and reports by return
  // value — turn its {error} into a throw so guard() can toast it like the rest.
  // The diagram exports take their options here; everything else ignores the
  // third argument, so one call shape serves both.
  const [diagramFont, setDiagramFont] = useState(
    () => (typeof localStorage === 'undefined' ? 'default' : loadPrefs(localStorage).diagramFont),
  );
  const self = (label, fn) => guard(label, () => {
    const r = fn(plc.measurements, plc.rows, { font: diagramFont });
    if (r?.error) throw new Error(r.error);
  });

  const dumpSql = async () => {
    try {
      toast?.('Building SQL dump…', 'info');
      const r = await downloadSqlDump(connection.id, model, { engine, database: connection?.database });
      toast?.(
        r?.success ? `SQL dump downloaded (${r.rows} rows, ${r.tables} tables)` : 'Dump failed',
        r?.success ? 'success' : 'error',
      );
    } catch (e) {
      toast?.(`Dump failed: ${e.message}`, 'error');
    }
  };

  const DIALECTS = [
    ['PostgreSQL', 'postgresql'], ['MySQL', 'mysql'], ['SQLite', 'sqlite'],
    ['SQL Server', 'mssql'], ['Oracle', 'oracle'],
  ];

  const GROUPS = [
    {
      g: 'Schema (SQL)',
      items: DIALECTS.map(([label, d]) => ({
        label,
        desc: `CREATE TABLE script (${d})`,
        icon: <Database size={18} color="#f59e0b" />,
        fn: () => guard(label, () => download(`${base}.${d}.sql`, schemaToSQL(model, d), 'text/sql')),
      })),
    },
    {
      g: 'Documentation',
      items: [
        {
          label: 'HTML docs', desc: 'Interactive data dictionary (.html)',
          icon: <BookOpen size={18} color="#06b6d4" />,
          fn: () => guard('HTML docs', () => downloadDbDocs(model, {
            name: connection?.name, database: connection?.database, engine,
          })),
        },
        {
          label: 'Markdown dictionary', desc: 'Data dictionary (.md)',
          icon: <FileText size={18} color="#94a3b8" />,
          fn: () => fmt('Markdown dictionary', `${base}.md`, toMarkdownDict, 'text/markdown'),
        },
        {
          label: 'SQL dump', desc: 'Schema + data backup (.sql)',
          icon: <Database size={18} color="#ef4444" />, fn: dumpSql,
        },
      ],
    },
    {
      g: 'Diagrams',
      items: [
        { label: 'DBML', desc: 'dbdiagram.io markup (.dbml)', icon: <Share2 size={18} color="#60a5fa" />, fn: () => fmt('DBML', `${base}.dbml`, toDBML) },
        { label: 'Mermaid ERD', desc: 'Markdown ER diagram (.mmd)', icon: <Workflow size={18} color="#10b981" />, fn: () => fmt('Mermaid', `${base}.mmd`, toMermaidERD) },
        { label: 'PlantUML', desc: 'UML entity diagram (.puml)', icon: <Workflow size={18} color="#f59e0b" />, fn: () => fmt('PlantUML', `${base}.puml`, toPlantUML) },
        { label: 'SVG diagram', desc: 'Vector ER diagram (.svg)', icon: <Network size={18} color="#a78bfa" />, fn: () => self('SVG diagram', exportSVGFile) },
        { label: 'PDF diagram', desc: 'Print-ready ER diagram (.pdf)', icon: <FileText size={18} color="#f87171" />, fn: () => self('PDF diagram', exportDiagramPDF) },
      ],
    },
    {
      g: 'Other engines',
      items: [
        { label: 'ClickHouse', desc: 'Columnar analytical DDL (.sql)', icon: <Database size={18} color="#fbbf24" />, fn: () => self('ClickHouse', exportClickHouse) },
        { label: 'MongoDB', desc: 'Collection validators (.js)', icon: <Server size={18} color="#10b981" />, fn: () => self('MongoDB', exportMongo) },
        { label: 'Neo4j Cypher', desc: 'Graph nodes & edges (.cypher)', icon: <Share2 size={18} color="#6366f1" />, fn: () => self('Neo4j Cypher', exportCypher) },
        { label: 'Cassandra CQL', desc: 'Wide-column schema (.cql)', icon: <Server size={18} color="#f97316" />, fn: () => self('Cassandra CQL', exportCQL) },
        { label: 'Redis', desc: 'Key-value schema model (.redis)', icon: <Database size={18} color="#ef4444" />, fn: () => self('Redis', exportRedis) },
        { label: 'Vector DB', desc: 'Qdrant / Milvus collections (.json)', icon: <Network size={18} color="#8b5cf6" />, fn: () => self('Vector DB', exportVector) },
      ],
    },
    {
      g: 'ORM & code',
      items: [
        { label: 'Prisma', desc: 'Prisma schema (.prisma)', icon: <Code2 size={18} color="#5eead4" />, fn: () => fmt('Prisma', `${base}.prisma`, toPrisma) },
        { label: 'TypeScript', desc: 'Typed interfaces (.ts)', icon: <Code2 size={18} color="#3b82f6" />, fn: () => fmt('TypeScript', `${base}.ts`, toTypeScript) },
        { label: 'Drizzle', desc: 'Drizzle schema (.ts)', icon: <Code2 size={18} color="#c5f74f" />, fn: () => fmt('Drizzle', `${base}.drizzle.ts`, toDrizzle) },
        { label: 'Zod', desc: 'Zod validators (.ts)', icon: <Code2 size={18} color="#3b82f6" />, fn: () => fmt('Zod', `${base}.zod.ts`, toZod) },
        { label: 'Sequelize', desc: 'Sequelize models (.js)', icon: <Code2 size={18} color="#52b0e7" />, fn: () => fmt('Sequelize', `${base}.sequelize.js`, toSequelize) },
        { label: 'TypeORM', desc: 'TypeORM entities (.ts)', icon: <Code2 size={18} color="#fe0902" />, fn: () => fmt('TypeORM', `${base}.typeorm.ts`, toTypeORM) },
        { label: 'Knex', desc: 'Knex migration (.js)', icon: <Code2 size={18} color="#d26b38" />, fn: () => fmt('Knex', `${base}.knex.js`, toKnexMigration) },
        { label: 'SQLAlchemy', desc: 'Python ORM models (.py)', icon: <Code2 size={18} color="#f59e0b" />, fn: () => fmt('SQLAlchemy', `${base}.py`, toSQLAlchemy) },
        { label: 'Django', desc: 'Django models (.py)', icon: <Code2 size={18} color="#10b981" />, fn: () => fmt('Django', `${base}.django.py`, toDjango) },
        { label: 'Pydantic', desc: 'Pydantic models (.py)', icon: <Code2 size={18} color="#e92063" />, fn: () => fmt('Pydantic', `${base}.pydantic.py`, toPydantic) },
        { label: 'Alembic', desc: 'Alembic migration (.py)', icon: <Code2 size={18} color="#ffd343" />, fn: () => fmt('Alembic', `${base}.alembic.py`, toAlembic) },
        { label: 'Java JPA', desc: 'JPA entities (.java)', icon: <Code2 size={18} color="#f89820" />, fn: () => fmt('Java JPA', `${base}.java`, toJavaJPA) },
        { label: 'Go GORM', desc: 'GORM structs (.go)', icon: <Code2 size={18} color="#00add8" />, fn: () => fmt('Go GORM', `${base}.go`, toGoGORM) },
        { label: 'EF Core', desc: 'C# entities (.cs)', icon: <Code2 size={18} color="#512bd4" />, fn: () => fmt('EF Core', `${base}.cs`, toEFCore) },
        { label: 'ActiveRecord', desc: 'Rails schema (.rb)', icon: <Code2 size={18} color="#cc0000" />, fn: () => fmt('ActiveRecord', `${base}.rb`, toActiveRecord) },
        { label: 'Ecto', desc: 'Elixir schemas (.ex)', icon: <Code2 size={18} color="#a020f0" />, fn: () => fmt('Ecto', `${base}.ex`, toEcto) },
      ],
    },
    {
      g: 'Contracts & data',
      items: [
        { label: 'JSON Schema', desc: 'Draft 2020-12 (.json)', icon: <FileJson size={18} color="#eab308" />, fn: () => fmt('JSON Schema', `${base}.schema.json`, toJSONSchema, 'application/json') },
        { label: 'OpenAPI', desc: 'Component schemas (.json)', icon: <FileJson size={18} color="#22c55e" />, fn: () => fmt('OpenAPI', `${base}.openapi.json`, toOpenAPISchemas, 'application/json') },
        { label: 'GraphQL', desc: 'SDL types (.graphql)', icon: <Share2 size={18} color="#e535ab" />, fn: () => fmt('GraphQL', `${base}.graphql`, toGraphQL) },
        { label: 'Avro', desc: 'Avro records (.avsc)', icon: <FileJson size={18} color="#1a73e8" />, fn: () => fmt('Avro', `${base}.avsc`, toAvro, 'application/json') },
        { label: 'Protobuf', desc: 'proto3 messages (.proto)', icon: <Network size={18} color="#4285f4" />, fn: () => fmt('Protobuf', `${base}.proto`, toProtobuf) },
      ],
    },
  ];

  return (
    <div className={styles.tabContent}>
      <div className={styles.infoHeader}>
        <Activity size={18} /> Export {connection?.database || connection?.name} &mdash;{' '}
        {allTables(model).length} tables, real SQL types
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 10px' }}>
        <span style={{ fontSize: 11, opacity: 0.7 }}>Diagram font</span>
        <select
          value={diagramFont}
          aria-label="Diagram font"
          onChange={(e) => {
            setDiagramFont(e.target.value);
            if (typeof localStorage !== 'undefined') setPref(localStorage, 'diagramFont', e.target.value);
          }}
          style={{ padding: '2px 6px', fontSize: 12 }}
        >
          {DIAGRAM_FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
        <span style={{ fontSize: 11, opacity: 0.55 }}>used by the SVG and PDF diagram exports</span>
      </div>
      {GROUPS.map((group) => (
        <React.Fragment key={group.g}>
          <div className={styles.infoSectionTitle}>{group.g}</div>
          <div className={styles.cmdGrid}>
            {group.items.map((c) => (
              <button type="button" key={c.label} className={styles.cmdCard} onClick={c.fn}>
                <span className={styles.cmdIcon}>{c.icon}</span>
                <span className={styles.cmdLabel}>{c.label}</span>
                <span className={styles.cmdDesc}>{c.desc}</span>
              </button>
            ))}
          </div>
        </React.Fragment>
      ))}
    </div>
  );
}
