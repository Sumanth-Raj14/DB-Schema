// ─────────────────────────────────────────────────────────────
//  PLC Schema Editor — Export Utilities (all 12 formats)
// ─────────────────────────────────────────────────────────────

import { sqlDefault } from './schemaDiff.js';
import { safeCheckExpression, checkRejectionNote } from './sqlExpr.js';

const DEFAULT_CONFIG = { bucket: 'plc', org: 'blackbox', tags: 'plc_ip,plc_port' };
const cfg = (config) => ({ ...DEFAULT_CONFIG, ...(config || {}) });

// ── Helper ──────────────────────────────────────────────────

export const downloadBlob = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }, 100);
};

// A key reference is "table", "table.column" or "table(column)". It is typed by hand or imported,
// so its names are cleaned the way table and column names are, and any other shape is left out.
function referenceClause(fk) {
  const t = String(fk).trim();
  const m = /^((?:[\p{L}\p{N}_$-]+\.)?[\p{L}\p{N}_$-]+)\s*\(\s*([\p{L}\p{N}_$-]+)\s*\)$/u.exec(t)
    || /^([\p{L}\p{N}_$-]+)(?:\.([\p{L}\p{N}_$-]+))?$/u.exec(t);
  if (!m) return null;
  const name = (s) => s.replace(/[^a-zA-Z0-9_]/g, '_');
  return m[1].split('.').map(name).join('.') + (m[2] ? `(${name(m[2])})` : '');
}

// ── Result grid → Excel (SpreadsheetML 2003; opens in Excel/LibreOffice, no deps) ──
const xmlEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function exportRowsToExcel(columns, rows, filename = 'results.xls') {
  const cell = (v) => {
    if (v == null) return '<Cell><Data ss:Type="String"></Data></Cell>';
    if (typeof v === 'number' && Number.isFinite(v)) return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`;
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return `<Cell><Data ss:Type="String">${xmlEsc(s)}</Data></Cell>`;
  };
  const head = `<Row>${columns.map((c) => `<Cell><Data ss:Type="String">${xmlEsc(c)}</Data></Cell>`).join('')}</Row>`;
  const body = rows.map((r) => `<Row>${columns.map((c) => cell(r[c])).join('')}</Row>`).join('');
  const xml = `<?xml version="1.0"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\n<Worksheet ss:Name="Results"><Table>${head}${body}</Table></Worksheet>\n</Workbook>`;
  downloadBlob(new Blob([xml], { type: 'application/vnd.ms-excel' }), filename);
}

// ── 1. JSON ─────────────────────────────────────────────────

export const exportJSON = (measurements, rows, config) => {
  const c = cfg(config);
  if (!rows || rows.length === 0) return { error: 'No fields to export' };
  const payload = { measurements, config: c, fields: rows };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  downloadBlob(blob, 'plc_schema.json');
  return { success: true };
};

// ── 2. SQL (RDBMS Dialects) ──────────────────────────────────

const generateSQLByDialect = (measurements, rows, config, dialect) => {
  const c = cfg(config);
  let sql = `-- ${dialect.toUpperCase()} Schema for PLC Editor\n`;
  sql += `-- Generated: ${new Date().toISOString()}\n\n`;

  let hasTotalTables = false;

  measurements.forEach(m => {
    const tname = m.id.replace(/[^a-zA-Z0-9_]/g, '_');

    // Definition objects carry a SQL body instead of columns.
    const objType = m.objType || 'table';
    if ((objType === 'view' || objType === 'matview') && m.viewSql && m.viewSql.trim()) {
      hasTotalTables = true;
      const body = m.viewSql.trim().replace(/;+\s*$/, '');
      if (objType === 'matview') {
        if (dialect === 'postgresql' || dialect === 'clickhouse') {
          sql += `CREATE MATERIALIZED VIEW ${tname} AS\n${body};\n\n`;
        } else {
          // MySQL/SQLite/MSSQL have no portable materialized view — emit a plain view + note.
          sql += `-- NOTE: ${dialect} has no materialized view; emitting a regular VIEW for ${tname}.\n`;
          sql += `CREATE VIEW ${tname} AS\n${body};\n\n`;
        }
      } else {
        sql += `CREATE VIEW ${tname} AS\n${body};\n\n`;
      }
      return;
    }
    // Procedures / functions / triggers: emit the user-authored DDL body verbatim
    // (routine syntax is too dialect-specific to templatize).
    if ((objType === 'procedure' || objType === 'function' || objType === 'trigger') && m.viewSql && m.viewSql.trim()) {
      hasTotalTables = true;
      const body = m.viewSql.trim().replace(/;+\s*$/, '');
      sql += `-- ${objType}: ${tname}\n${body};\n\n`;
      return;
    }

    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;
    hasTotalTables = true;

    // ClickHouse engine requirement
    const isClickHouse = dialect === 'clickhouse';

    sql += `CREATE TABLE ${isClickHouse ? 'IF NOT EXISTS ' : ''}${tname} (\n`;

    const hasPK = mRows.some(r => r.pk);
    if (!hasPK) { 
      if (dialect === 'postgresql') sql += "    id SERIAL PRIMARY KEY,\n";
      else if (dialect === 'mysql') sql += "    id INT AUTO_INCREMENT PRIMARY KEY,\n";
      else if (dialect === 'sqlite') sql += "    id INTEGER PRIMARY KEY AUTOINCREMENT,\n";
      else if (dialect === 'mssql') sql += "    id INT IDENTITY(1,1) PRIMARY KEY,\n";
      else if (dialect === 'clickhouse') sql += "    id UInt32,\n";
      else sql += "    id INT PRIMARY KEY,\n";
    }

    if (dialect === 'clickhouse') {
      sql += "    timestamp DateTime DEFAULT now(),\n";
    } else {
      sql += "    timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,\n";
    }

    const tags = c.tags.split(',').map(t => t.trim()).filter(t => t !== '');
    tags.forEach(t => {
      sql += `    ${t.replace(/[^a-zA-Z0-9_]/g, '_')} VARCHAR(255),\n`;
    });

    const colDefs = [];
    const fkConstraints = [];
    const idxDefs = [];

    mRows.forEach(r => {
      if (!r.key) return;
      const colName = r.key.replace(/[^a-zA-Z0-9_]/g, '_');
      let sqltype = "INT";

      if (r.itype === 'float') sqltype = dialect === 'clickhouse' ? "Float64" : "FLOAT";
      else if (r.dtype.toLowerCase().startsWith('bit')) sqltype = dialect === 'postgresql' ? "BOOLEAN" : (dialect === 'mssql' ? 'BIT' : 'TINYINT(1)');
      else if (r.dtype === 'i32' || r.dtype === 'u32') sqltype = dialect === 'clickhouse' ? "Int64" : "BIGINT";

      if (r.pk && !isClickHouse) sqltype += " PRIMARY KEY";
      if (r.nn && !r.pk) sqltype += " NOT NULL";
      if (r.uq && !r.pk && !isClickHouse) sqltype += " UNIQUE";
      if (r.def) sqltype += ` DEFAULT ${sqlDefault(r.def)}`;

      if (r.ai && !r.pk) {
        if (dialect === 'postgresql') sqltype = sqltype.replace(/INT|BIGINT/, 'SERIAL');
        else if (dialect === 'mysql') sqltype += ' AUTO_INCREMENT';
        else if (dialect === 'sqlite') sqltype = 'INTEGER PRIMARY KEY AUTOINCREMENT';
        else if (dialect === 'mssql') sqltype += ' IDENTITY(1,1)';
      }
      
      if (r.chk && !isClickHouse) {
        // A CHECK is free-form SQL, so it cannot be quoted safe like an
        // identifier — "> 0); DROP TABLE users; --" would close the constraint
        // and keep going. Validate the shape; drop it with a note if it could
        // escape, rather than emitting a script that does something else.
        const safe = safeCheckExpression(r.chk);
        if (safe) sqltype += ` CHECK (${colName} ${safe})`;
        else idxDefs.push(checkRejectionNote(colName, r.chk));
      }

      if (r.tag && !isClickHouse) idxDefs.push(`CREATE INDEX idx_${tname}_${colName} ON ${tname} (${colName});`);
      if (r.fk && !isClickHouse) {
        const to = referenceClause(r.fk);
        if (to) fkConstraints.push(`    FOREIGN KEY (${colName}) REFERENCES ${to}`);
        else idxDefs.push(`-- Foreign key on ${colName} left out: "${String(r.fk).replace(/[\s;'"]+/g, ' ').slice(0, 60)}" is not a table or table.column.`);
      }

      colDefs.push(`    ${colName} ${sqltype}`);
    });

    const bodyParts = colDefs.concat(fkConstraints);
    sql += bodyParts.join(",\n") + "\n)";
    
    if (isClickHouse) {
      const orderKeys = hasPK ? mRows.filter(r => r.pk).map(r => r.key) : ['id'];
      sql += `\nENGINE = MergeTree()\nORDER BY (${orderKeys.join(', ')})`;
    }
    
    sql += ";\n";
    if (idxDefs.length > 0) sql += idxDefs.join("\n") + "\n";
    sql += "\n";
  });

  if (!hasTotalTables) return { error: 'No fields to export' };
  const blob = new Blob([sql], { type: 'text/plain' });
  downloadBlob(blob, `schema_${dialect}.sql`);
  return { success: true };
};

export const exportPostgreSQL = (m, r, c) => generateSQLByDialect(m, r, c, 'postgresql');
export const exportMySQL      = (m, r, c) => generateSQLByDialect(m, r, c, 'mysql');
export const exportSQLite     = (m, r, c) => generateSQLByDialect(m, r, c, 'sqlite');
export const exportMSSQL      = (m, r, c) => generateSQLByDialect(m, r, c, 'mssql');
export const exportClickHouse = (m, r, c) => generateSQLByDialect(m, r, c, 'clickhouse');
export const exportSQL        = exportPostgreSQL; // Default alias

// ── 3. TSDB (InfluxDB Line Protocol) ───────────────────────

export const exportTSDB = (measurements, rows, config) => {
  const c = cfg(config);
  const lines = [];
  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;

    const baseTags = c.tags.split(',').map((t, i) => `${t.trim()}=val${i + 1}`).join(',');
    const fields = [];
    const dynTags = [];

    mRows.forEach(r => {
      if (!r.key) return;
      if (r.tag) dynTags.push(`${r.key}=tag_val`);
      else fields.push(`${r.key}=${r.itype === 'float' ? '0.0' : '0i'}`);
    });

    const finalTags = dynTags.length > 0 ? (baseTags + ',' + dynTags.join(',')) : baseTags;
    if (fields.length > 0 || dynTags.length > 0) {
      lines.push(`${m.id},${finalTags} ${fields.length ? fields.join(',') : 'dummy=0i'} ${Date.now() * 1000000}`);
    }
  });

  if (lines.length === 0) return { error: 'No fields to export' };
  const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
  downloadBlob(blob, 'schema.lp');
  return { success: true };
};

// ── 4. Documentation (HTML) ────────────────────────────────

export const generateDocs = (measurements, rows, config) => {
  const c = cfg(config);
  if (!rows || rows.length === 0) return { error: 'No fields to export' };

  let h = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Schema Documentation — ${xmlEsc(c.bucket)}</title>`;
  h += `<style>
    * { margin:0; padding:0; box-sizing:border-box }
    body { font-family:"Segoe UI",system-ui,sans-serif; background:#0f172a; color:#e2e8f0; padding:24px }
    h1 { font-size:24px; margin-bottom:8px }
    h2 { font-size:18px; margin:24px 0 8px; color:#3b82f6; border-bottom:1px solid #1e293b; padding-bottom:4px }
    table { width:100%; border-collapse:collapse; margin:8px 0 16px }
    th { background:#1e293b; padding:6px 10px; text-align:left; font-size:12px; color:#94a3b8 }
    td { padding:6px 10px; border-bottom:1px solid #1e293b; font-size:12px }
    .badge { display:inline-block; padding:1px 5px; border-radius:3px; font-size:10px; margin-right:3px }
    .b-pk { background:#854d0e; color:#fcd34d }
    .b-nn { background:#1e3a5f; color:#93c5fd }
    .b-uq { background:#3b0764; color:#d8b4fe }
    .b-tag { background:#064e3b; color:#6ee7b7 }
    .b-ai { background:#78350f; color:#fdba74 }
    .b-fk { background:#1e293b; color:#f87171 }
    .nav { position:fixed; top:0; left:0; width:200px; height:100vh; background:#0d1117; padding:16px; overflow-y:auto; border-right:1px solid #1e293b }
    .nav a { display:block; padding:4px 8px; color:#94a3b8; text-decoration:none; font-size:12px; border-radius:4px; margin:2px 0 }
    .nav a:hover { background:#1e293b; color:#e2e8f0 }
    .content { margin-left:216px }
    .meta { color:#64748b; font-size:11px; margin-bottom:16px }
  </style></head><body>`;

  h += `<div class="nav"><div style="font-weight:700;margin-bottom:12px;color:#3b82f6">Tables</div>`;
  const e = (v) => xmlEsc(v ?? '');   // everything typed or imported
  measurements.forEach(m => { h += `<a href="#${e(m.id)}">${e(m.label)}</a>`; });
  h += `</div><div class="content"><h1>${e(c.bucket)} Schema Documentation</h1>`;
  h += `<div class="meta">Generated: ${new Date().toLocaleString()} &bull; Org: ${e(c.org)} &bull; Tables: ${measurements.length} &bull; Total fields: ${rows.length}</div>`;

  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    h += `<h2 id="${e(m.id)}">${e(m.label)} <span style="font-size:12px;color:#64748b">(${e(m.regStart)}–${e(m.regEnd)}, ${mRows.length} fields)</span></h2>`;
    h += `<table><tr><th>#</th><th>Field</th><th>Register</th><th>Type</th><th>Width</th><th>Constraints</th><th>Description</th></tr>`;
    mRows.forEach((r, i) => {
      let badges = '';
      if (r.pk) badges += '<span class="badge b-pk">PK</span>';
      if (r.nn) badges += '<span class="badge b-nn">NN</span>';
      if (r.uq) badges += '<span class="badge b-uq">UQ</span>';
      if (r.tag) badges += '<span class="badge b-tag">TAG</span>';
      if (r.ai) badges += '<span class="badge b-ai">AI</span>';
      if (r.fk) badges += `<span class="badge b-fk">FK→${e(r.fk)}</span>`;
      if (r.chk) badges += `<span class="badge" style="background:#1e293b;color:#f59e0b">CHK:${e(r.chk)}</span>`;

      h += `<tr>
        <td>${i + 1}</td>
        <td><b>${e(r.key)}</b></td>
        <td>${e(r.reg)}</td>
        <td>${e(r.dtype)} / ${e(r.itype)}</td>
        <td>${e(r.w)}</td>
        <td>${badges}</td>
        <td>${e(r.desc)}</td>
      </tr>`;
    });
    h += `</table>`;
  });

  h += `</div></body></html>`;
  const blob = new Blob([h], { type: 'text/html' });
  downloadBlob(blob, 'schema_docs.html');
  return { success: true };
};

// ── 5. CSV ──────────────────────────────────────────────────

export const exportCSV = (measurements, rows) => {
  if (!rows || rows.length === 0) return { error: 'No fields to export' };

  const header = 'measurement,register,offset,key,dtype,itype,width,pk,fk,nn,uq,def,tag,ai,chk,desc';
  const lines = [header];

  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;

    lines.push(`# ${m.label} (${m.id})`);

    mRows.forEach(r => {
      const escape = (v) => {
        const s = String(v == null ? '' : v);
        return s.includes(',') || s.includes('"') || s.includes('\n')
          ? `"${s.replace(/"/g, '""')}"` : s;
      };
      lines.push([
        escape(m.id),
        escape(r.reg),
        escape(r.off),
        escape(r.key),
        escape(r.dtype),
        escape(r.itype),
        escape(r.w),
        r.pk ? '1' : '0',
        escape(r.fk || ''),
        r.nn ? '1' : '0',
        r.uq ? '1' : '0',
        escape(r.def || ''),
        r.tag ? '1' : '0',
        r.ai ? '1' : '0',
        escape(r.chk || ''),
        escape(r.desc || '')
      ].join(','));
    });
  });

  if (lines.length <= 1) return { error: 'No fields to export' };
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  downloadBlob(blob, 'plc_schema.csv');
  return { success: true };
};

// ── 6. Vector DB ────────────────────────────────────────────

export const exportVector = (measurements, rows, config) => {
  const c = cfg(config);
  if (!rows || rows.length === 0) return { error: 'No fields to export' };

  const collections = [];

  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;

    const payloadSchema = {};
    mRows.forEach(r => {
      if (!r.key) return;
      let fieldType = 'int64';
      if (r.itype === 'float') fieldType = 'float64';
      else if (r.dtype.toLowerCase().startsWith('bit')) fieldType = 'bool';
      else if (r.dtype === 'u32' || r.dtype === 'i32') fieldType = 'int64';
      payloadSchema[r.key] = { type: fieldType, indexed: !!r.tag };
    });

    collections.push({
      collection_name: m.id,
      vector_dimension: 384,
      payload_schema: payloadSchema,
      metadata: {
        bucket: c.bucket,
        org: c.org,
        tags: c.tags.split(',').map(t => t.trim()).filter(t => t !== ''),
        register_range: `${m.regStart}-${m.regEnd}`,
        description: m.label
      }
    });
  });

  if (collections.length === 0) return { error: 'No fields to export' };

  const payload = {
    _comment: `Vector DB schema for ${c.bucket} — generated ${new Date().toISOString()}`,
    org: c.org,
    bucket: c.bucket,
    collections
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  downloadBlob(blob, 'schema_vector.json');
  return { success: true };
};

// ── 7. MongoDB ──────────────────────────────────────────────

export const exportMongo = (measurements, rows, config) => {
  const c = cfg(config);
  if (!rows || rows.length === 0) return { error: 'No fields to export' };

  let js = '// MongoDB Schema for PLC Editor\n';
  js += `// Generated: ${new Date().toISOString()}\n`;
  js += `// Bucket: ${c.bucket}  Org: ${c.org}\n\n`;
  js += `use ${c.bucket};\n\n`;

  let hasCollections = false;

  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;
    hasCollections = true;

    const colName = m.id.replace(/[^a-zA-Z0-9_]/g, '_');

    // Build properties for JSON schema validator
    const properties = {
      timestamp: { bsonType: 'date', description: 'Sample timestamp' }
    };
    const required = ['timestamp'];

    const tags = c.tags.split(',').map(t => t.trim()).filter(t => t !== '');
    tags.forEach(t => {
      properties[t] = { bsonType: 'string', description: `Tag: ${t}` };
    });

    const indexFields = [];

    mRows.forEach(r => {
      if (!r.key) return;
      let bsonType = 'int';
      if (r.itype === 'float') bsonType = 'double';
      else if (r.dtype.toLowerCase().startsWith('bit')) bsonType = 'bool';
      else if (r.dtype === 'u32' || r.dtype === 'i32') bsonType = 'long';

      const prop = { bsonType, description: r.desc || r.key };
      if (r.def) prop.description += ` (default: ${r.def})`;
      properties[r.key] = prop;

      if (r.nn) required.push(r.key);
      if (r.tag) indexFields.push(r.key);
    });

    const validator = {
      $jsonSchema: {
        bsonType: 'object',
        required,
        properties
      }
    };

    js += `db.createCollection("${colName}", {\n`;
    js += `  validator: ${JSON.stringify(validator, null, 4).split('\n').join('\n  ')}\n`;
    js += `});\n\n`;

    // Indexes
    js += `db.${colName}.createIndex({ "timestamp": 1 });\n`;
    tags.forEach(t => {
      js += `db.${colName}.createIndex({ "${t}": 1 });\n`;
    });
    indexFields.forEach(f => {
      js += `db.${colName}.createIndex({ "${f}": 1 });\n`;
    });
    js += '\n';
  });

  if (!hasCollections) return { error: 'No fields to export' };
  const blob = new Blob([js], { type: 'application/javascript' });
  downloadBlob(blob, 'schema_mongo.js');
  return { success: true };
};

// ── 8. Neo4j Cypher ─────────────────────────────────────────

export const exportCypher = (measurements, rows, config) => {
  const c = cfg(config);
  if (!rows || rows.length === 0) return { error: 'No fields to export' };

  let cypher = '// Neo4j Cypher Schema for PLC Editor\n';
  cypher += `// Generated: ${new Date().toISOString()}\n`;
  cypher += `// Bucket: ${c.bucket}  Org: ${c.org}\n\n`;

  let hasNodes = false;

  // Collect FK relationships to emit after all nodes
  const relationships = [];

  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;
    hasNodes = true;

    const label = m.id.replace(/[^a-zA-Z0-9_]/g, '_');

    // CREATE node with all properties
    const props = [`bucket: '${c.bucket}'`, `org: '${c.org}'`, `timestamp: datetime()`];

    const tags = c.tags.split(',').map(t => t.trim()).filter(t => t !== '');
    tags.forEach(t => {
      props.push(`${t}: ''`);
    });

    const uniqueKeys = [];
    const indexFields = [];

    mRows.forEach(r => {
      if (!r.key) return;
      let val = '0';
      if (r.itype === 'float') val = '0.0';
      else if (r.dtype.toLowerCase().startsWith('bit')) val = 'false';
      if (r.def) {
        const d = String(r.def).trim();
        // Cypher escapes embedded single quotes with a backslash.
        val = /^-?(0|[1-9]\d*)(\.\d+)?$/.test(d) ? d : `'${d.replace(/'/g, "\\'")}'`;
      }
      props.push(`${r.key}: ${val}`);

      if (r.pk || r.uq) uniqueKeys.push(r.key);
      if (r.tag) indexFields.push(r.key);

      if (r.fk) {
        // Parse FK reference — expect format "table(column)" or "table.column"
        const fkMatch = r.fk.match(/^([a-zA-Z0-9_]+)/);
        if (fkMatch) {
          relationships.push({ from: label, to: fkMatch[1], field: r.key, fk: r.fk });
        }
      }
    });

    cypher += `// --- ${m.label} ---\n`;
    cypher += `CREATE (n:${label} {\n  ${props.join(',\n  ')}\n});\n\n`;

    // Unique constraints
    uniqueKeys.forEach(k => {
      cypher += `CREATE CONSTRAINT ${label}_${k}_unique IF NOT EXISTS FOR (n:${label}) REQUIRE n.${k} IS UNIQUE;\n`;
    });

    // Indexes for tagged fields
    indexFields.forEach(f => {
      cypher += `CREATE INDEX ${label}_${f}_idx IF NOT EXISTS FOR (n:${label}) ON (n.${f});\n`;
    });

    cypher += '\n';
  });

  // Relationships from FK references
  if (relationships.length > 0) {
    cypher += '// --- Relationships ---\n';
    relationships.forEach(rel => {
      cypher += `MATCH (a:${rel.from}), (b:${rel.to})\n`;
      const quoted = (v) => `'${String(v).replace(/[\\']/g, '\\$&')}'`;
      cypher += `CREATE (a)-[:REFERENCES { field: ${quoted(rel.field)}, fk: ${quoted(rel.fk)} }]->(b);\n\n`;
    });
  }

  if (!hasNodes) return { error: 'No fields to export' };
  const blob = new Blob([cypher], { type: 'text/plain' });
  downloadBlob(blob, 'schema_neo4j.cypher');
  return { success: true };
};

// ── 9. Redis ────────────────────────────────────────────────

export const exportRedis = (measurements, rows, config) => {
  const c = cfg(config);
  if (!rows || rows.length === 0) return { error: 'No fields to export' };

  let redis = '# Redis Schema for PLC Editor\n';
  redis += `# Generated: ${new Date().toISOString()}\n`;
  redis += `# Bucket: ${c.bucket}  Org: ${c.org}\n\n`;

  let hasCommands = false;

  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;
    hasCommands = true;

    const key = `${c.bucket}:${m.id}`;

    redis += `# ── ${m.label} ──\n`;

    // HSET for each field
    mRows.forEach(r => {
      if (!r.key) return;
      let val = '0';
      if (r.itype === 'float') val = '0.0';
      else if (r.dtype.toLowerCase().startsWith('bit')) val = '0';
      if (r.def) val = String(r.def);
      redis += `HSET "${key}" "${r.key}" "${val}"\n`;
    });

    redis += '\n';

    // Store field metadata
    redis += `# Field metadata\n`;
    mRows.forEach(r => {
      if (!r.key) return;
      redis += `HSET "${key}:meta:${r.key}" "dtype" "${r.dtype}" "itype" "${r.itype}" "width" "${r.w}"`;
      if (r.desc) redis += ` "desc" "${r.desc}"`;
      redis += '\n';
    });

    redis += '\n';

    // Index sets for tagged fields
    const taggedFields = mRows.filter(r => r.key && r.tag);
    if (taggedFields.length > 0) {
      redis += `# Tag indexes\n`;
      taggedFields.forEach(r => {
        redis += `SADD "${c.bucket}:idx:${m.id}:${r.key}" ""\n`;
      });
      redis += '\n';
    }

    // Add measurement to the bucket set
    redis += `SADD "${c.bucket}:measurements" "${m.id}"\n\n`;
  });

  if (!hasCommands) return { error: 'No fields to export' };
  const blob = new Blob([redis], { type: 'text/plain' });
  downloadBlob(blob, 'schema_redis.redis');
  return { success: true };
};

// ── 10. Cassandra CQL ───────────────────────────────────────

export const exportCQL = (measurements, rows, config) => {
  const c = cfg(config);
  if (!rows || rows.length === 0) return { error: 'No fields to export' };

  let cql = '-- Cassandra CQL Schema for PLC Editor\n';
  cql += `-- Generated: ${new Date().toISOString()}\n`;
  cql += `-- Bucket: ${c.bucket}  Org: ${c.org}\n\n`;

  // Keyspace
  const ksName = c.bucket.replace(/[^a-zA-Z0-9_]/g, '_');
  cql += `CREATE KEYSPACE IF NOT EXISTS ${ksName}\n`;
  cql += `  WITH replication = { 'class': 'SimpleStrategy', 'replication_factor': 1 };\n\n`;
  cql += `USE ${ksName};\n\n`;

  let hasTables = false;

  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;
    hasTables = true;

    const tname = m.id.replace(/[^a-zA-Z0-9_]/g, '_');

    cql += `-- ${m.label}\n`;
    cql += `CREATE TABLE IF NOT EXISTS ${tname} (\n`;

    // Partition key: first tag (plc_ip)
    const tags = c.tags.split(',').map(t => t.trim()).filter(t => t !== '');
    tags.forEach(t => {
      cql += `    ${t.replace(/[^a-zA-Z0-9_]/g, '_')} text,\n`;
    });

    // Clustering key: timestamp
    cql += `    timestamp timestamp,\n`;

    mRows.forEach(r => {
      if (!r.key) return;
      const colName = r.key.replace(/[^a-zA-Z0-9_]/g, '_');
      let cqlType = 'int';
      if (r.itype === 'float') cqlType = 'double';
      else if (r.dtype.toLowerCase().startsWith('bit')) cqlType = 'boolean';
      else if (r.dtype === 'u32' || r.dtype === 'i32') cqlType = 'bigint';
      cql += `    ${colName} ${cqlType},\n`;
    });

    // Primary key: partition = first tag (or plc_ip), clustering = timestamp
    const partitionKey = tags.length > 0 ? tags[0].replace(/[^a-zA-Z0-9_]/g, '_') : 'plc_ip';
    cql += `    PRIMARY KEY ((${partitionKey}), timestamp)\n`;
    cql += `) WITH CLUSTERING ORDER BY (timestamp DESC)\n`;
    cql += `  AND default_time_to_live = 2592000;\n\n`;
  });

  if (!hasTables) return { error: 'No fields to export' };
  const blob = new Blob([cql], { type: 'text/plain' });
  downloadBlob(blob, 'schema_cassandra.cql');
  return { success: true };
};

// ── 11. MQTT Topic Structure ────────────────────────────────

export const exportMQTT = (measurements, rows, config) => {
  const c = cfg(config);
  if (!rows || rows.length === 0) return { error: 'No fields to export' };

  let txt = '# MQTT Topic Structure for PLC Editor\n';
  txt += `# Generated: ${new Date().toISOString()}\n`;
  txt += `# Bucket: ${c.bucket}  Org: ${c.org}\n\n`;

  let hasTopics = false;
  const topicTree = [];

  measurements.forEach(m => {
    const mRows = rows.filter(r => r.sub === m.id);
    if (mRows.length === 0) return;
    hasTopics = true;

    txt += `# ── ${m.label} ──\n`;

    mRows.forEach(r => {
      if (!r.key) return;
      const topic = `${c.org}/${c.bucket}/${m.id}/${r.key}`;
      topicTree.push(topic);
      txt += `${topic}\n`;
      txt += `#   dtype: ${r.dtype}, itype: ${r.itype}, width: ${r.w}`;
      if (r.tag) txt += ', [TAG]';
      if (r.pk) txt += ', [PK]';
      if (r.desc) txt += `, desc: ${r.desc}`;
      txt += '\n';
    });

    txt += '\n';
  });

  if (!hasTopics) return { error: 'No fields to export' };

  // Topic tree summary
  txt += '# ── Topic Tree Summary ──\n';
  txt += `# Root: ${c.org}/${c.bucket}/\n`;
  txt += `# Total topics: ${topicTree.length}\n`;
  txt += `# Measurements: ${measurements.filter(m => rows.some(r => r.sub === m.id)).length}\n`;
  txt += '#\n';
  txt += '# Tree:\n';
  txt += `#   ${c.org}/\n`;
  txt += `#   └── ${c.bucket}/\n`;

  const activeMeasurements = measurements.filter(m => rows.some(r => r.sub === m.id));
  activeMeasurements.forEach((m, mi) => {
    const mRows = rows.filter(r => r.sub === m.id && r.key);
    const isLast = mi === activeMeasurements.length - 1;
    const branch = isLast ? '└──' : '├──';
    const continuation = isLast ? '    ' : '│   ';
    txt += `#       ${branch} ${m.id}/\n`;
    mRows.forEach((r, ri) => {
      const leafBranch = ri === mRows.length - 1 ? '└──' : '├──';
      txt += `#       ${continuation} ${leafBranch} ${r.key}\n`;
    });
  });

  txt += '\n';

  const blob = new Blob([txt], { type: 'text/plain' });
  downloadBlob(blob, 'schema_mqtt.txt');
  return { success: true };
};

// ── 12. (generateDocs is #4 above — 12 exports total) ──────
//    downloadBlob, exportJSON, exportSQL, exportTSDB,
//    generateDocs, exportCSV, exportVector, exportMongo,
//    exportCypher, exportRedis, exportCQL, exportMQTT
