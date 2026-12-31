import React from 'react';
import { useSchema } from '../contexts/SchemaContext';
import styles from './TableEditorTabs.module.css';
import { 
  Database, Network, FileJson, Server, Activity, 
  Share2, TestTube2, Diff, Wrench, RefreshCcw, FileText,
  KeyRound, ShieldAlert, Zap, BookOpen, Code2,
  Compass, FileType, TableProperties, Search,
  ArrowRight, Info, Smartphone, ExternalLink,
  Layers, Hash, Plug, Workflow, Lightbulb, List, Bot, Users
} from 'lucide-react';
import {
  exportJSON, exportCSV, exportVector,
  exportMongo, exportCypher, exportRedis, exportCQL,
  exportMQTT, exportTSDB, generateDocs,
  exportPostgreSQL, exportMySQL, exportSQLite, exportMSSQL, exportClickHouse
} from '../utils/exportUtils';
import { exportDBMLFile, exportMermaidFile, exportSVGFile, exportDiagramPDF } from '../utils/diagramExport';
import { exportPlantUML, exportPrisma, exportTypeScript, exportSQLAlchemy, exportDjango, exportJSONSchema, exportOpenAPI,
  exportGraphQL, exportZod, exportDrizzle, exportPydantic, exportJavaJPA, exportGoGORM, exportAvro, exportProtobuf, exportMarkdownDict,
  exportSequelize, exportTypeORM, exportKnex, exportEFCore, exportActiveRecord, exportEcto, exportAlembic } from '../utils/formats';

/* ================================================================ */
/*  Commands View                                                  */
/* ================================================================ */

export function CommandsView() {
  const { measurements, rows, config, setActiveModal, toast } = useSchema();

  const handleExport = (fn) => {
    try {
      fn(measurements, rows, config);
      toast('Export initialized', 'info');
    } catch {
      toast('Export failed', 'error');
    }
  };

  const EXPORT_CARDS = [
    { id: 'html',   label: 'HTML Report', desc: 'Data Dictionary Documentation (.html)', icon: <BookOpen size={18} color="#06b6d4" />, fn: generateDocs },
    { id: 'tsdb',   label: 'Line Protocol', desc: 'Native InfluxDB TSDB format (.lp)', icon: <Activity size={18} color="#3b82f6" />, fn: exportTSDB },
    { id: 'postgres',label: 'PostgreSQL', desc: 'Standard relational schema (.sql)', icon: <Database size={18} color="#f59e0b" />, fn: exportPostgreSQL },
    { id: 'mysql',   label: 'MySQL', desc: 'Auto-incrementing RDBMS schema (.sql)', icon: <Database size={18} color="#fcd34d" />, fn: exportMySQL },
    { id: 'sqlite',  label: 'SQLite', desc: 'Embedded SQL schema (.sql)', icon: <Database size={18} color="#94a3b8" />, fn: exportSQLite },
    { id: 'mssql',   label: 'MS SQL Server', desc: 'T-SQL relational schema (.sql)', icon: <Database size={18} color="#ef4444" />, fn: exportMSSQL },
    { id: 'clickhouse',label: 'ClickHouse', desc: 'Columnar analytical db (.sql)', icon: <Database size={18} color="#fbbf24" />, fn: exportClickHouse },
    { id: 'vector', label: 'Vector DB', desc: 'Qdrant / Milvus collections (.json)', icon: <Network size={18} color="#8b5cf6" />, fn: exportVector },
    { id: 'mongo',  label: 'MongoDB', desc: 'NoSQL document schema (.js)', icon: <Server size={18} color="#10b981" />, fn: exportMongo },
    { id: 'neo4j',  label: 'Neo4j Cypher', desc: 'Graph nodes & edges (.cypher)', icon: <Share2 size={18} color="#6366f1" />, fn: exportCypher },
    { id: 'dbml',   label: 'DBML', desc: 'dbdiagram.io markup (.dbml)', icon: <Share2 size={18} color="#60a5fa" />, fn: exportDBMLFile },
    { id: 'mermaid',label: 'Mermaid ERD', desc: 'Markdown ER diagram (.md)', icon: <Workflow size={18} color="#10b981" />, fn: exportMermaidFile },
    { id: 'plantuml', label: 'PlantUML', desc: 'UML entity diagram (.puml)', icon: <Workflow size={18} color="#f59e0b" />, fn: exportPlantUML },
    { id: 'prisma', label: 'Prisma', desc: 'Prisma ORM schema (.prisma)', icon: <Code2 size={18} color="#5eead4" />, fn: exportPrisma },
    { id: 'typescript', label: 'TypeScript', desc: 'Typed interfaces (.ts)', icon: <Code2 size={18} color="#3b82f6" />, fn: exportTypeScript },
    { id: 'sqlalchemy', label: 'SQLAlchemy', desc: 'Python ORM models (.py)', icon: <Code2 size={18} color="#f59e0b" />, fn: exportSQLAlchemy },
    { id: 'django', label: 'Django', desc: 'Django ORM models (.py)', icon: <Code2 size={18} color="#10b981" />, fn: exportDjango },
    { id: 'jsonschema', label: 'JSON Schema', desc: 'JSON Schema draft 2020-12 (.json)', icon: <FileJson size={18} color="#eab308" />, fn: exportJSONSchema },
    { id: 'openapi', label: 'OpenAPI', desc: 'OpenAPI 3 component schemas (.json)', icon: <FileJson size={18} color="#22c55e" />, fn: exportOpenAPI },
    { id: 'graphql', label: 'GraphQL', desc: 'GraphQL SDL types (.graphql)', icon: <Share2 size={18} color="#e535ab" />, fn: exportGraphQL },
    { id: 'zod', label: 'Zod', desc: 'TypeScript Zod schemas (.ts)', icon: <Code2 size={18} color="#3b82f6" />, fn: exportZod },
    { id: 'drizzle', label: 'Drizzle ORM', desc: 'Drizzle pg schema (.ts)', icon: <Code2 size={18} color="#c5f74f" />, fn: exportDrizzle },
    { id: 'pydantic', label: 'Pydantic', desc: 'Python Pydantic models (.py)', icon: <Code2 size={18} color="#e92063" />, fn: exportPydantic },
    { id: 'jpa', label: 'Java JPA', desc: 'JPA entity classes (.java)', icon: <Code2 size={18} color="#f89820" />, fn: exportJavaJPA },
    { id: 'gorm', label: 'Go GORM', desc: 'Go GORM structs (.go)', icon: <Code2 size={18} color="#00add8" />, fn: exportGoGORM },
    { id: 'avro', label: 'Apache Avro', desc: 'Avro record schemas (.avsc)', icon: <FileJson size={18} color="#1a73e8" />, fn: exportAvro },
    { id: 'protobuf', label: 'Protobuf', desc: 'proto3 messages (.proto)', icon: <FileType size={18} color="#4285f4" />, fn: exportProtobuf },
    { id: 'mddict', label: 'Data Dictionary', desc: 'Markdown data dictionary (.md)', icon: <BookOpen size={18} color="#94a3b8" />, fn: exportMarkdownDict },
    { id: 'sequelize', label: 'Sequelize', desc: 'Sequelize models (.js)', icon: <Code2 size={18} color="#52b0e7" />, fn: exportSequelize },
    { id: 'typeorm', label: 'TypeORM', desc: 'TypeORM entities (.ts)', icon: <Code2 size={18} color="#fe0902" />, fn: exportTypeORM },
    { id: 'knex', label: 'Knex', desc: 'Knex.js migration (.js)', icon: <Code2 size={18} color="#d26b38" />, fn: exportKnex },
    { id: 'efcore', label: 'EF Core', desc: 'C# Entity Framework (.cs)', icon: <Code2 size={18} color="#512bd4" />, fn: exportEFCore },
    { id: 'activerecord', label: 'ActiveRecord', desc: 'Rails schema.rb (.rb)', icon: <Code2 size={18} color="#cc0000" />, fn: exportActiveRecord },
    { id: 'ecto', label: 'Ecto', desc: 'Elixir Ecto schemas (.ex)', icon: <Code2 size={18} color="#a020f0" />, fn: exportEcto },
    { id: 'alembic', label: 'Alembic', desc: 'Python Alembic migration (.py)', icon: <Code2 size={18} color="#ffd343" />, fn: exportAlembic },
    { id: 'svg',    label: 'SVG Diagram', desc: 'Vector ER diagram (.svg)', icon: <Network size={18} color="#a78bfa" />, fn: exportSVGFile },
    { id: 'pdf',    label: 'PDF Diagram', desc: 'Print-ready ER diagram (.pdf)', icon: <FileText size={18} color="#f87171" />, fn: exportDiagramPDF },
    { id: 'redis',  label: 'Redis', desc: 'Key-value schema model (.redis)', icon: <Database size={18} color="#ef4444" />, fn: exportRedis },
    { id: 'cql',    label: 'Cassandra CQL', desc: 'Wide-column schema (.cql)', icon: <Server size={18} color="#f97316" />, fn: exportCQL },
    { id: 'mqtt',   label: 'MQTT Topics', desc: 'Broker topic structure (.txt)', icon: <Activity size={18} color="#06b6d4" />, fn: exportMQTT },
    { id: 'json',   label: 'JSON Archive', desc: 'Raw application state (.json)', icon: <FileJson size={18} color="#ec4899" />, fn: exportJSON },
    { id: 'csv',    label: 'CSV Data', desc: 'Basic tabular comma-separated', icon: <FileText size={18} color="#94a3b8" />, fn: exportCSV },
  ];

  const ACTION_CARDS = [
    { id: 'validate', label: 'Validate Schema', desc: 'Check for overlaps and constraints', icon: <Wrench size={18} color="#ef4444" />,    action: () => setActiveModal('validator') },
    { id: 'testdata', label: 'Test Data', desc: 'Generate random mock data', icon: <TestTube2 size={18} color="#a855f7" />, action: () => setActiveModal('testdata') },
    { id: 'diff',     label: 'Schema Diff', desc: 'Compare against previous version', icon: <Diff size={18} color="#0369a1" />,      action: () => setActiveModal('diff') },
    { id: 'reveng',   label: 'Import schema', desc: 'From a database, a file or pasted text', icon: <RefreshCcw size={18} color="#b45309" />, action: () => setActiveModal('reveng') }
  ];

  return (
    <div className={styles.tabContent}>
      <h2 className={styles.infoTitle}>Schema Actions</h2>
      <div className={styles.cardsGrid}>
        {ACTION_CARDS.map(c => (
          <div key={c.id} className={styles.card} onClick={c.action}>
            <div className={styles.cardHeader}>{c.icon} {c.label}</div>
            <div className={styles.cardDesc}>{c.desc}</div>
          </div>
        ))}
      </div>

      <h2 className={[styles.infoTitle, 'u-margin-top-32px'].filter(Boolean).join(' ')}>Exports</h2>
      <div className={styles.cardsGrid}>
        {EXPORT_CARDS.map(c => (
          <div key={c.id} className={styles.card} onClick={() => handleExport(c.fn)}>
            <div className={styles.cardHeader}>{c.icon} {c.label}</div>
            <div className={styles.cardDesc}>{c.desc}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ================================================================ */
/*  Info View                                                      */
/* ================================================================ */

export function InfoView({ currentMeas, filteredRows }) {
  const { rows, config, measurements } = useSchema();

  const title = currentMeas ? currentMeas.label : 'All Measurements';
  const totalFields = filteredRows.length;
  
  const integerCount = filteredRows.filter(r => r.itype === 'integer').length;
  const floatCount = filteredRows.filter(r => r.itype === 'float').length;
  const tagCount = filteredRows.filter(r => r.tag).length;
  const pkCount = filteredRows.filter(r => r.pk).length;
  const fkCount = filteredRows.filter(r => r.fk).length;
  const nnCount = filteredRows.filter(r => r.nn).length;
  const uqCount = filteredRows.filter(r => r.uq).length;
  const aiCount = filteredRows.filter(r => r.ai).length;
  const chkCount = filteredRows.filter(r => r.chk).length;
  const bitCount = filteredRows.filter(r => (r.dtype || '').toLowerCase().startsWith('bit')).length;

  const sqlPreview = `-- DDL Preview for ${title}
CREATE TABLE ${currentMeas ? currentMeas.id : 'schema_all'} (
    id SERIAL PRIMARY KEY,
    timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
${filteredRows.slice(0, 5).map(r => `    ${r.key} ${r.itype === 'float' ? 'FLOAT' : 'INT'}${r.nn ? ' NOT NULL' : ''}`).join(',\n')}
${filteredRows.length > 5 ? `    -- ... and ${filteredRows.length - 5} more columns` : ''}
);`;

  const typeDist = [
    { label: 'Integer', count: integerCount, pct: totalFields ? Math.round(integerCount / totalFields * 100) : 0, color: '#3b82f6' },
    { label: 'Float', count: floatCount, pct: totalFields ? Math.round(floatCount / totalFields * 100) : 0, color: '#f59e0b' },
    { label: 'Bit', count: bitCount, pct: totalFields ? Math.round(bitCount / totalFields * 100) : 0, color: '#8b5cf6' },
    { label: 'Tagged', count: tagCount, pct: totalFields ? Math.round(tagCount / totalFields * 100) : 0, color: '#10b981' },
  ];

  const largestMeas = measurements.length > 0
    ? measurements.map(m => ({ name: m.label, count: rows.filter(r => r.sub === m.id).length }))
        .sort((a, b) => b.count - a.count)[0]
    : null;

  return (
    <div className={styles.tabContent}>
      <div className={styles.infoGrid}>
        <div className={styles.infoSection}>
          <h2 className={styles.infoTitle}>Schema Metadata: {title}</h2>
          
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Total Fields</span>
            <span className={styles.statValue}>{totalFields}</span>
          </div>
          {largestMeas && (
            <div className={styles.statRow}>
              <span className={styles.statLabel}>Largest Table</span>
              <span className={styles.statValue}>{largestMeas.name} ({largestMeas.count})</span>
            </div>
          )}
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Bit-packed Fields</span>
            <span className={styles.statValue}>{bitCount}</span>
          </div>
          <div className="u-margin-top-16px u-margin-bottom-4px">
            {typeDist.map(t => t.count > 0 && (
              <div key={t.label} className="u-display-flex u-align-items-center u-gap-8px u-margin-bottom-4px u-font-size-12px">
              <span className="u-width-60px u-color-text-muted">{t.label}</span>
                <div className="u-flex-1 u-height-16px u-background-snippet-bg u-border-radius-8px u-overflow-hidden">
                  <div style={{ height: '100%', width: `${t.pct}%`, background: t.color, borderRadius: 8, transition: 'width 0.5s ease' }} />
                </div>
                <span className="u-width-50px u-text-align-right u-color-text-main u-font-family-fira-code-monospace u-font-size-11px">{t.count} ({t.pct}%)</span>
              </div>
            ))}
          </div>

          <h2 className={[styles.infoTitle, 'u-margin-top-24px'].filter(Boolean).join(' ')}>Constraints</h2>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Primary Keys (PK)</span>
            <span className={styles.statValue}>{pkCount}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Foreign Keys (FK)</span>
            <span className={styles.statValue}>{fkCount}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Not Null (NN)</span>
            <span className={styles.statValue}>{nnCount}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Unique (UQ)</span>
            <span className={styles.statValue}>{uqCount}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Auto-Increment (AI)</span>
            <span className={styles.statValue}>{aiCount}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Check Constraints</span>
            <span className={styles.statValue}>{chkCount}</span>
          </div>

          <h2 className={[styles.infoTitle, 'u-margin-top-24px'].filter(Boolean).join(' ')}>Global Config</h2>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Influx Bucket</span>
            <span className={styles.statValue}>{config.bucket || 'plc'}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Organization</span>
            <span className={styles.statValue}>{config.org || 'blackbox'}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Global Tags</span>
            <span className={styles.statValue}>{(config.tags || '').split(',').filter(Boolean).length || 0}</span>
          </div>
        </div>

        <div className={styles.infoSection}>
          <h2 className={styles.infoTitle}>Code Preview (SQL)</h2>
          <div className={styles.codePreview}>{sqlPreview}</div>

          <h2 className={[styles.infoTitle, 'u-margin-top-24px'].filter(Boolean).join(' ')}>Type Distribution</h2>
          <div className="u-margin-top-8px u-font-size-11px u-color-text-muted">
            {typeDist.filter(t => t.count > 0).map(t => (
              <div key={t.label} className="u-margin-bottom-2px">
                {t.label}: {t.count} fields ({t.pct}%)
              </div>
            ))}
          </div>

          <h2 className={[styles.infoTitle, 'u-margin-top-24px'].filter(Boolean).join(' ')}>Measurements Overview</h2>
          {measurements.map(m => {
            const mCount = rows.filter(r => r.sub === m.id).length;
            return (
              <div key={m.id} className={[styles.statRow, 'u-padding-4px-0 u-font-size-12px'].filter(Boolean).join(' ')}>
                <span className={styles.statLabel}>
                  <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: m.color, marginRight: 6 }} />
                  {m.label}
                </span>
                <span className={styles.statValue}>{mCount} fields</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ================================================================ */
/*  Guide View  —  Beginner-Friendly Walkthrough                    */
/* ================================================================ */

// The user guide now lives in its own component so the whole app can reach it
// (Learn -> Reference -> User guide). Re-exported here so the PLC editor's Guide
// tab keeps working and there is only ever ONE copy of the documentation.
export { default as GuideView } from './UserGuide';
