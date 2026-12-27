/**
 * dbDocsGenerate.js — self-contained interactive HTML documentation for a
 * LIVE database (Dataedo / SchemaSpy class).
 *
 * Pure: `generateDbHtmlDocs(model, meta)` turns a RelationalSchema (the model
 * produced by `buildRelationalSchema`) into ONE standalone HTML string: inline
 * CSS, a small inline vanilla-JS sidebar filter, no external assets, so the
 * output can be saved, emailed, hosted, or printed to PDF via the browser.
 *
 * `meta` keeps its historical keys ({ connectionName|name, database, engine,
 * generatedAt, includeSystem }) and additionally accepts `overlay` — the local
 * descriptions dictionary `{ tables: { [tableName]: { description?, columns:
 * { [columnName]: string } } } }`. Overlay descriptions win over live comments.
 *
 * `analyzeDocs(tables)` is an exported pure helper (SchemaSpy-parity anomaly
 * analysis) so it stays unit-testable; the generator renders its result as the
 * trailing ANALYSIS section.
 *
 * `downloadDbDocs(model, meta)` is the only DOM-touching part: it wraps the
 * string in a Blob and triggers a client-side `.html` download.
 */

/** HTML-escape text for safe interpolation into element bodies/attributes. */
import { buildSchemaSvg } from './erdSvg.js';
import { computeRelationships } from './relationalModel.js';

export function escapeHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const esc = escapeHtml;

/** Stable, DOM-safe anchor id for a (schema, table) pair — slugified schema.table. */
export function anchorId(schema, name) {
  return 'tbl_' + String(schema || '').replace(/[^\w]+/g, '_') + '__' + String(name || '').replace(/[^\w]+/g, '_');
}

/** Compact human number, e.g. 12345 → "12,345". */
function fmtNum(n) {
  if (n == null || Number.isNaN(Number(n))) return '';
  return Number(n).toLocaleString('en-US');
}

/* ------------------------------------------------------------------ */
/* Analysis (SchemaSpy parity) — pure and unit-testable.               */
/* ------------------------------------------------------------------ */

/** First primary-key column of a table, or null. */
function firstPkColumn(t) {
  if (t.primaryKey && t.primaryKey.length) return t.primaryKey[0];
  const pk = (t.columns || []).find((c) => c.isPk);
  return pk ? pk.name : null;
}

/**
 * Analyze a flat list of model Tables for common schema anomalies.
 * Views are ignored (they legitimately lack PKs and FKs).
 * @param {Array} tables  Flat Table[] (see relationalModel.js).
 * @returns {{ noPk: string[], orphans: string[],
 *   impliedFks: {table:string, column:string, refTable:string, refColumn:string}[],
 *   nullableHeavy: {table:string, pct:number}[] }}
 */
export function analyzeDocs(tables) {
  const list = (tables || []).filter((t) => (t.kind || 'table') === 'table');

  const noPk = list.filter((t) => !firstPkColumn(t)).map((t) => t.name);

  // Tables referenced by someone else's FK (bare-name match, case-insensitive).
  const referenced = new Set();
  for (const t of list) {
    for (const fk of t.foreignKeys || []) referenced.add(String(fk.refTable || '').toLowerCase());
  }
  const orphans = list
    .filter((t) => !(t.foreignKeys || []).length && !referenced.has(t.name.toLowerCase()))
    .map((t) => t.name);

  // Implied FKs: column `x_id` / `xId`, a table `x` or `xs` with a PK exists,
  // and no declared FK already covers that column.
  // ponytail: naive add-an-s pluralization; irregular plurals stay undetected.
  const byLower = new Map();
  for (const t of list) if (!byLower.has(t.name.toLowerCase())) byLower.set(t.name.toLowerCase(), t);
  const impliedFks = [];
  for (const t of list) {
    const declared = new Set((t.foreignKeys || []).flatMap((fk) => fk.columns || []));
    for (const c of t.columns || []) {
      if (declared.has(c.name)) continue;
      let base = null;
      if (/^.+_id$/i.test(c.name)) base = c.name.slice(0, -3);
      else if (/^.+[a-z0-9]Id$/.test(c.name)) base = c.name.slice(0, -2);
      if (!base) continue;
      const ref = byLower.get(base.toLowerCase()) || byLower.get(base.toLowerCase() + 's');
      if (!ref || ref === t) continue;
      const refColumn = firstPkColumn(ref);
      if (!refColumn) continue;
      impliedFks.push({ table: t.name, column: c.name, refTable: ref.name, refColumn });
    }
  }

  // Tables where more than 60% of columns are nullable.
  const nullableHeavy = [];
  for (const t of list) {
    const cols = t.columns || [];
    if (!cols.length) continue;
    const pct = Math.round((cols.filter((c) => c.nullable).length / cols.length) * 100);
    if (pct > 60) nullableHeavy.push({ table: t.name, pct });
  }

  return { noPk, orphans, impliedFks, nullableHeavy };
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/** Overlay lookup: table entry for a table name (case-sensitive per contract). */
function overlayTable(overlay, tableName) {
  return (overlay && overlay.tables && overlay.tables[tableName]) || null;
}

/** Render one column's flag chips; the FK chip links to the referenced table. */
function columnFlags(col, table, ctx) {
  const chips = [];
  if (col.isPk) chips.push('<span class="chip chip-pk">PK</span>');
  if (col.isFk) {
    const fk = (table.foreignKeys || []).find((f) => (f.columns || []).includes(col.name));
    const aid = fk ? ctx.resolveFk(fk, table.schema) : null;
    if (fk && aid) {
      chips.push(`<a class="chip chip-fk" href="#${aid}" title="References ${esc(fk.refTable)}">FK → ${esc(fk.refTable)}</a>`);
    } else if (fk) {
      chips.push(`<span class="chip chip-fk" title="References ${esc(fk.refTable)}">FK → ${esc(fk.refTable)}</span>`);
    } else {
      chips.push('<span class="chip chip-fk">FK</span>');
    }
  }
  if (col.isUnique && !col.isPk) chips.push('<span class="chip chip-uq">UQ</span>');
  if (col.isAutoIncrement) chips.push('<span class="chip chip-ai">AI</span>');
  return chips.join(' ');
}

/** Render the columns table for one table/view. */
function columnsTable(table, ctx) {
  const ov = overlayTable(ctx.overlay, table.name);
  const rows = (table.columns || []).map((c, i) => {
    const def = c.default != null && String(c.default) !== '' ? `<code>${esc(c.default)}</code>` : '<span class="dim">—</span>';
    const desc = (ov && ov.columns && ov.columns[c.name] != null ? ov.columns[c.name] : c.comment) || '';
    return `<tr>
      <td class="num">${i + 1}</td>
      <td class="colname${c.isPk ? ' pk' : ''}">${esc(c.name)}</td>
      <td><code class="type">${esc(c.type || c.rawType || '')}</code></td>
      <td class="ctr">${c.nullable ? '<span class="dim">YES</span>' : '<span class="no">NO</span>'}</td>
      <td>${def}</td>
      <td class="flags">${columnFlags(c, table, ctx) || '<span class="dim">—</span>'}</td>
      <td class="comment">${desc ? esc(desc) : '<span class="dim">—</span>'}</td>
    </tr>`;
  }).join('\n');
  return `<table class="cols">
    <thead><tr>
      <th class="num">#</th><th>Column</th><th>Type</th><th class="ctr">Nullable</th>
      <th>Default</th><th>Keys</th><th>Description</th>
    </tr></thead>
    <tbody>${rows || '<tr><td colspan="7" class="dim">No columns introspected.</td></tr>'}</tbody>
  </table>`;
}

/** Render the constraints block (PK, FKs w/ cross-links, uniques, indexes, checks, referenced-by). */
function constraintsBlock(table, ctx) {
  const parts = [];

  const pk = table.primaryKey || [];
  if (pk.length) {
    parts.push(`<div class="cx"><span class="cx-k">Primary key</span><span class="cx-v"><code>${pk.map(esc).join(', ')}</code></span></div>`);
  }

  const fks = table.foreignKeys || [];
  if (fks.length) {
    const items = fks.map((fk) => {
      const cols = (fk.columns || []).map(esc).join(', ');
      const refCols = (fk.refColumns || []).map(esc).join(', ');
      const aid = ctx.resolveFk(fk, table.schema);
      const refLabel = `${esc(fk.refTable)}(${refCols})`;
      const ref = aid ? `<a href="#${aid}">${refLabel}</a>` : refLabel;
      const rules = [
        fk.onDelete ? `ON DELETE ${esc(fk.onDelete)}` : '',
        fk.onUpdate ? `ON UPDATE ${esc(fk.onUpdate)}` : '',
      ].filter(Boolean).join(' · ');
      return `<li><code>${cols}</code> <span class="arrow">→</span> ${ref}${rules ? ` <span class="rule">${rules}</span>` : ''}</li>`;
    }).join('\n');
    parts.push(`<div class="cx"><span class="cx-k">Foreign keys</span><ul class="cx-list">${items}</ul></div>`);
  }

  const pkSig = pk.join(',');
  const seen = new Set([pkSig]);
  const uniqueList = [];
  for (const ix of (table.indexes || [])) {
    if (!ix.unique || ix.primary) continue;
    const sig = (ix.columns || []).join(',');
    if (!sig || seen.has(sig)) continue;
    seen.add(sig); uniqueList.push({ name: ix.name, columns: ix.columns });
  }
  for (const u of (table.uniques || [])) {
    const sig = (u.columns || []).join(',');
    if (!sig || seen.has(sig)) continue;
    seen.add(sig); uniqueList.push({ name: u.name, columns: u.columns });
  }
  if (uniqueList.length) {
    const items = uniqueList.map((u) =>
      `<li><code>${(u.columns || []).map(esc).join(', ')}</code>${u.name ? ` <span class="rule">${esc(u.name)}</span>` : ''}</li>`
    ).join('\n');
    parts.push(`<div class="cx"><span class="cx-k">Unique</span><ul class="cx-list">${items}</ul></div>`);
  }

  const nonPkIx = (table.indexes || []).filter((ix) => !ix.primary);
  if (nonPkIx.length) {
    const items = nonPkIx.map((ix) =>
      `<li><code>${esc(ix.name || '')}</code> (<code>${(ix.columns || []).map(esc).join(', ')}</code>)${ix.unique ? ' <span class="rule">UNIQUE</span>' : ''}</li>`
    ).join('\n');
    parts.push(`<div class="cx"><span class="cx-k">Indexes</span><ul class="cx-list">${items}</ul></div>`);
  }

  const checks = table.checks || [];
  if (checks.length) {
    const items = checks.map((ck) =>
      `<li>${ck.name ? `<code>${esc(ck.name)}</code>: ` : ''}<code>${esc(ck.definition || '')}</code></li>`
    ).join('\n');
    parts.push(`<div class="cx"><span class="cx-k">Checks</span><ul class="cx-list">${items}</ul></div>`);
  }

  // Reverse FKs: who points at me (computed once per document).
  const refs = ctx.referencedBy.get(anchorId(table.schema, table.name)) || [];
  if (refs.length) {
    const items = refs.map((r) =>
      `<li><a href="#${r.aid}">${esc(r.label)}</a> <span class="rule">(${(r.columns || []).map(esc).join(', ')})</span></li>`
    ).join('\n');
    parts.push(`<div class="cx"><span class="cx-k">Referenced by</span><ul class="cx-list">${items}</ul></div>`);
  }

  if (!parts.length) return '';
  return `<div class="constraints">${parts.join('\n')}</div>`;
}

/** Render one table/view section. */
function tableSection(table, ctx) {
  const isView = table.kind !== 'table';
  const aid = anchorId(table.schema, table.name);
  const kindLabel = table.kind === 'materialized_view' ? 'MATERIALIZED VIEW' : isView ? 'VIEW' : 'TABLE';
  const meta = [];
  if (table.rowCount != null) meta.push(`<span class="rowc">${fmtNum(table.rowCount)} rows</span>`);
  meta.push(`<span class="colc">${(table.columns || []).length} cols</span>`);

  const ov = overlayTable(ctx.overlay, table.name);
  const description = (ov && ov.description != null ? ov.description : table.comment) || '';

  const viewDef = isView && table.definition
    ? `<div class="viewdef"><div class="cx-k">Definition</div><pre>${esc(table.definition)}</pre></div>`
    : '';

  return `<section class="tbl" id="${aid}">
    <div class="tbl-head">
      <h3>${esc(table.schema)}<span class="dot">.</span>${esc(table.name)}</h3>
      <span class="kind ${isView ? 'kind-view' : 'kind-table'}">${kindLabel}</span>
      <span class="tbl-meta">${meta.join('')}</span>
      <a class="totop" href="#top" title="Back to top">↑</a>
    </div>
    ${description ? `<p class="tbl-comment">${esc(description)}</p>` : ''}
    ${columnsTable(table, ctx)}
    ${constraintsBlock(table, ctx)}
    ${viewDef}
  </section>`;
}

/** Render the ANALYSIS section from analyzeDocs output. */
function analysisSection(analysis, linkFor) {
  const nameLink = (n) => {
    const aid = linkFor(n);
    return aid ? `<a href="#${aid}"><code>${esc(n)}</code></a>` : `<code>${esc(n)}</code>`;
  };
  const sub = (title, why, itemsHtml) => `<div class="an-sub">
    <h3>${esc(title)}</h3>
    <p class="an-why">${esc(why)}</p>
    ${itemsHtml || '<p class="dim an-none">None found.</p>'}
  </div>`;

  const noPk = analysis.noPk.length
    ? `<ul class="an-list">${analysis.noPk.map((n) => `<li>${nameLink(n)}</li>`).join('')}</ul>` : '';
  const orphans = analysis.orphans.length
    ? `<ul class="an-list">${analysis.orphans.map((n) => `<li>${nameLink(n)}</li>`).join('')}</ul>` : '';
  const implied = analysis.impliedFks.length
    ? `<ul class="an-list">${analysis.impliedFks.map((f) =>
        `<li>${nameLink(f.table)}.<code>${esc(f.column)}</code> <span class="arrow">→</span> ${nameLink(f.refTable)}.<code>${esc(f.refColumn)}</code></li>`
      ).join('')}</ul>` : '';
  const nullable = analysis.nullableHeavy.length
    ? `<ul class="an-list">${analysis.nullableHeavy.map((t) =>
        `<li>${nameLink(t.table)} <span class="rule">${esc(t.pct)}% of columns nullable</span></li>`
      ).join('')}</ul>` : '';

  return `<section class="analysis" id="analysis">
    <h2 class="schema-title">Analysis</h2>
    ${sub('Tables without a primary key',
      'Rows in these tables cannot be uniquely addressed — replication, ORMs and safe updates all need a primary key.', noPk)}
    ${sub('Orphan tables',
      'No foreign keys in or out — possibly unused, or relationships exist in application code without database enforcement.', orphans)}
    ${sub('Implied foreign keys',
      'Column names that look like references but have no declared constraint, so the database cannot enforce integrity.', implied)}
    ${sub('Nullable-heavy tables',
      'More than 60% of columns are nullable — often a sign of missing NOT NULL constraints or several entities merged into one table.', nullable)}
  </section>`;
}

/**
 * Build a self-contained interactive HTML documentation string for a live DB.
 * @param {Object} model  RelationalSchema from buildRelationalSchema.
 * @param {Object} [meta] { connectionName|name, database, engine, generatedAt,
 *                          includeSystem, overlay } — `overlay` is the local
 *                          descriptions dictionary; it wins over live comments.
 * @returns {string} A complete `<!doctype html>` document.
 */
export function generateDbHtmlDocs(model, meta = {}) {
  const m = model || {};
  const engine = meta.engine || m.engine || 'unknown';
  const database = meta.database || m.database || 'database';
  const connectionName = meta.connectionName || meta.name || '';
  const generatedAt = meta.generatedAt || m.generatedAt || Date.now();
  const includeSystem = !!meta.includeSystem;
  const overlay = meta.overlay || null;

  const schemas = (m.schemas || []).filter((s) => includeSystem || !s.system);
  const flat = [];
  for (const s of schemas) flat.push(...(s.tables || []), ...(s.views || []));

  // Anchor resolution: qualified first, bare name as fallback (engines that
  // don't qualify FK targets), mirroring computeRelationships.
  const byQual = new Map();
  const byBare = new Map();
  for (const t of flat) {
    const aid = anchorId(t.schema, t.name);
    byQual.set(`${t.schema}.${t.name}`.toLowerCase(), aid);
    const bare = String(t.name).toLowerCase();
    if (!byBare.has(bare)) byBare.set(bare, aid);
  }
  const resolveFk = (fk, fromSchema) =>
    byQual.get(`${fk.refSchema || fromSchema}.${fk.refTable}`.toLowerCase()) ||
    byBare.get(String(fk.refTable || '').toLowerCase()) || null;

  // Reverse-FK map: target anchor id → [{aid, label, columns}] of referencing tables.
  const referencedBy = new Map();
  for (const t of flat) {
    for (const fk of t.foreignKeys || []) {
      const target = resolveFk(fk, t.schema);
      if (!target) continue;
      if (!referencedBy.has(target)) referencedBy.set(target, []);
      referencedBy.get(target).push({
        aid: anchorId(t.schema, t.name),
        label: `${t.schema}.${t.name}`,
        columns: fk.columns || [],
      });
    }
  }

  const ctx = { overlay, resolveFk, referencedBy };

  // Summary counts.
  let nTables = 0, nViews = 0, nCols = 0, nFks = 0;
  for (const s of schemas) {
    nTables += (s.tables || []).length;
    nViews += (s.views || []).length;
  }
  for (const t of flat) {
    nCols += (t.columns || []).length;
    nFks += (t.foreignKeys || []).length;
  }

  // Sidebar TOC.
  const toc = schemas.map((s) => {
    const objs = [...(s.tables || []), ...(s.views || [])];
    if (!objs.length) return '';
    const links = objs.map((t) => {
      const isView = t.kind !== 'table';
      return `<li data-name="${esc(t.name.toLowerCase())}"><a href="#${anchorId(s.name, t.name)}"><span class="ti ${isView ? 'ti-view' : 'ti-table'}"></span>${esc(t.name)}${isView ? ' <span class="toc-view">view</span>' : ''}</a></li>`;
    }).join('\n');
    return `<div class="toc-group"><div class="toc-schema">${esc(s.name)} <span class="toc-count">${objs.length}</span></div><ul>${links}</ul></div>`;
  }).join('\n');

  // Body sections.
  const sections = schemas.map((s) => {
    const objs = [...(s.tables || []), ...(s.views || [])];
    if (!objs.length) return '';
    const body = objs.map((t) => tableSection(t, ctx)).join('\n');
    return `<div class="schema-block"><h2 id="schema_${esc(String(s.name).replace(/[^\w]+/g, '_'))}" class="schema-title">${esc(s.name)}</h2>${body}</div>`;
  }).join('\n');

  const analysis = analysisSection(analyzeDocs(flat), (name) => byBare.get(String(name).toLowerCase()) || null);

  // An ER diagram embedded in the document itself, which is the thing DbSchema
  // and Dataedo docs have and a bare table list does not: you can see the shape
  // of the database before reading any of it. Inline SVG so the file stays
  // self-contained and prints — no external image, no script.
  let diagram = '';
  if (meta.diagram !== false && flat.length > 1) {
    try {
      const rels = computeRelationships({ schemas });
      const built = buildSchemaSvg(flat, rels, { title: `${database} schema` });
      if (built) {
        const note = built.omitted > 0
          ? `<div class="diag-note">Showing the ${flat.length - built.omitted} most connected of ${flat.length} objects. The full list is below.</div>`
          : '';
        diagram = `<section class="diag"><h2 class="schema-title">Schema diagram</h2>`
          + `<div class="diag-legend"><span class="dl dl-pk">PK</span> primary key`
          + ` <span class="dl dl-fk">FK</span> foreign key`
          + ` <span class="dl dl-uq">UQ</span> unique`
          + ` <span class="dl-dash"></span> optional relationship</div>`
          + `<div class="diag-wrap">${built.svg}</div>${note}</section>`;
      }
    } catch {
      // Documentation is worth more than a diagram: if layout fails for an odd
      // schema, the rest of the document is still generated.
      diagram = '';
    }
  }

  const genDate = new Date(generatedAt);
  const genStr = Number.isNaN(genDate.getTime()) ? '' : genDate.toLocaleString();

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(database)} — Database Documentation</title>
<style>
  :root {
    --bg: #ffffff; --panel: #f7f8fa; --line: #e2e6eb; --line2: #eef1f4;
    --text: #1b2430; --muted: #5a6675; --dim: #97a1ae;
    --blue: #2563eb; --purple: #7c3aed; --orange: #d97706; --red: #dc2626; --green: #059669;
    --accent: #4f46e5;
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 14px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  }
  code, pre, .type { font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; }
  a { color: var(--blue); text-decoration: none; }
  a:hover { text-decoration: underline; }

  .layout { display: flex; align-items: flex-start; }

  /* Sidebar TOC */
  .sidebar {
    position: sticky; top: 0; height: 100vh; width: 280px; flex-shrink: 0;
    background: var(--panel); border-right: 1px solid var(--line);
    overflow-y: auto; padding: 16px 0;
  }
  .sidebar-head { padding: 0 16px 12px; border-bottom: 1px solid var(--line); margin-bottom: 8px; }
  .sidebar-head .db { font-size: 15px; font-weight: 700; word-break: break-all; }
  .sidebar-head .eng { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; margin-top: 3px; }
  .filter { width: calc(100% - 32px); margin: 10px 16px 6px; padding: 7px 10px; font-size: 13px;
            border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--text); }
  .filter:focus { outline: none; border-color: var(--accent); }
  .diag { margin: 18px 0 26px; }
  /* Scale the diagram to the page. Scrolling instead would let a table sit
     off-screen with nothing to say so — a reader would simply never see it. */
  .diag-wrap { border: 1px solid var(--line); border-radius: 6px; background: #fff; padding: 8px; }
  .diag-wrap svg { display: block; width: 100%; max-width: 100%; height: auto; }
  .diag-legend { margin: 6px 0 8px; font-size: 11px; color: var(--dim); }
  .dl { display: inline-block; margin-left: 10px; padding: 0 4px; border-radius: 3px;
        font-family: ui-monospace, monospace; font-size: 9px; font-weight: 700; }
  .dl-pk { color: #b45309; background: #fef3c7; }
  .dl-fk { color: #1d4ed8; background: #dbeafe; }
  .dl-uq { color: #475569; background: #e2e8f0; }
  .dl-dash { display: inline-block; margin-left: 10px; width: 22px; border-top: 1.5px dashed #64748b;
             transform: translateY(-3px); }
  .diag-note { margin-top: 6px; font-size: 11px; color: var(--dim); font-style: italic; }
  @media print { .diag-wrap { overflow: visible; page-break-inside: avoid; } .diag-wrap svg { width: 100%; } }
  .toc-group { margin: 8px 0; }
  .toc-schema { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .07em;
                color: var(--dim); padding: 6px 16px 4px; }
  .toc-count { color: var(--dim); font-weight: 600; }
  .toc-view { font-size: 9.5px; color: var(--purple); text-transform: uppercase; letter-spacing: .05em; }
  .sidebar ul { list-style: none; margin: 0; padding: 0; }
  .sidebar li a { display: flex; align-items: center; gap: 8px; padding: 4px 16px 4px 20px; color: var(--text); font-size: 13px; }
  .sidebar li a:hover { background: var(--line2); text-decoration: none; }
  .ti { width: 8px; height: 8px; border-radius: 2px; flex-shrink: 0; background: var(--blue); }
  .ti-view { background: var(--purple); border-radius: 50%; }

  /* Content */
  .content { flex: 1; min-width: 0; padding: 28px 36px 120px; max-width: 1100px; }
  .doc-head h1 { font-size: 24px; margin: 0 0 4px; }
  .doc-head .sub { color: var(--muted); font-size: 13px; margin-bottom: 18px; }
  .stats { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 28px; }
  .stat { background: var(--panel); border: 1px solid var(--line); border-radius: 9px; padding: 10px 16px; min-width: 92px; }
  .stat .n { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .stat .l { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .05em; }

  .schema-title { font-size: 17px; margin: 34px 0 6px; padding-bottom: 6px; border-bottom: 2px solid var(--line);
                  text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }

  .tbl { border: 1px solid var(--line); border-radius: 10px; margin: 18px 0; overflow: hidden; background: var(--bg); }
  .tbl-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px; background: var(--panel); border-bottom: 1px solid var(--line); }
  .tbl-head h3 { margin: 0; font-size: 15.5px; font-weight: 700; }
  .tbl-head .dot { color: var(--dim); margin: 0 1px; }
  .kind { font-size: 9.5px; font-weight: 700; letter-spacing: .06em; padding: 2px 6px; border-radius: 4px; border: 1px solid; }
  .kind-table { color: var(--blue); border-color: var(--blue); }
  .kind-view { color: var(--purple); border-color: var(--purple); }
  .tbl-meta { display: flex; gap: 8px; margin-left: auto; }
  .tbl-meta span { font-size: 11px; color: var(--muted); background: var(--bg); border: 1px solid var(--line); border-radius: 10px; padding: 1px 9px; font-variant-numeric: tabular-nums; }
  .totop { color: var(--dim); font-size: 15px; margin-left: 4px; }
  .tbl-comment { margin: 0; padding: 10px 16px 0; color: var(--muted); font-size: 13px; font-style: italic; }

  table.cols { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.cols th { text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--dim);
                  font-weight: 700; padding: 8px 10px; border-bottom: 1px solid var(--line); background: var(--bg); position: sticky; top: 0; }
  table.cols td { padding: 6px 10px; border-bottom: 1px solid var(--line2); vertical-align: top; }
  table.cols tr:last-child td { border-bottom: none; }
  table.cols td.num, table.cols th.num { width: 34px; color: var(--dim); text-align: right; font-variant-numeric: tabular-nums; }
  td.ctr, th.ctr { text-align: center; }
  .colname { font-weight: 600; }
  .colname.pk { color: var(--orange); }
  code.type { font-size: 12px; color: var(--muted); }
  .no { color: var(--red); font-weight: 600; }
  .dim { color: var(--dim); }
  td.comment { color: var(--muted); max-width: 280px; }
  td.flags { white-space: nowrap; }

  .chip { font-size: 9px; font-weight: 700; letter-spacing: .04em; padding: 1px 4px; border-radius: 3px; border: 1px solid; }
  .chip-pk { color: var(--orange); border-color: var(--orange); }
  .chip-fk { color: var(--red); border-color: var(--red); }
  a.chip-fk { color: var(--red); }
  .chip-uq { color: var(--purple); border-color: var(--purple); }
  .chip-ai { color: var(--green); border-color: var(--green); }

  .constraints { padding: 12px 16px; background: var(--panel); border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; }
  .cx { display: flex; gap: 12px; align-items: baseline; }
  .cx-k { flex-shrink: 0; width: 110px; font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--dim); }
  .cx-v, .cx-list { font-size: 13px; }
  .cx-list { margin: 0; padding-left: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
  .cx-list li { line-height: 1.5; }
  .arrow { color: var(--dim); }
  .rule { color: var(--dim); font-size: 11.5px; }
  code { background: var(--line2); border-radius: 4px; padding: 0 4px; font-size: 12px; }
  .viewdef { padding: 12px 16px; border-top: 1px solid var(--line); }
  .viewdef .cx-k { width: auto; margin-bottom: 6px; }
  .viewdef pre { margin: 0; padding: 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 7px;
                 overflow-x: auto; font-size: 12px; white-space: pre-wrap; word-break: break-word; }

  .analysis .an-sub { margin: 18px 0; }
  .analysis h3 { margin: 0 0 2px; font-size: 14.5px; }
  .an-why { margin: 0 0 8px; color: var(--muted); font-size: 12.5px; }
  .an-list { margin: 0; padding-left: 18px; font-size: 13px; display: flex; flex-direction: column; gap: 3px; }
  .an-none { margin: 0; font-size: 13px; }

  .empty { color: var(--muted); padding: 40px; text-align: center; }

  @media print {
    .sidebar, .filter, .totop { display: none !important; }
    .content { max-width: none; padding: 0; }
    .tbl { page-break-before: always; break-inside: avoid; page-break-inside: avoid; box-shadow: none; }
    table.cols th { position: static; }
    a { color: var(--text); }
    body { font-size: 11px; }
  }
  @media (max-width: 760px) {
    .sidebar { display: none; }
    .content { padding: 20px 16px 80px; }
  }
</style>
</head>
<body>
<a id="top"></a>
<div class="layout">
  <nav class="sidebar">
    <div class="sidebar-head">
      <div class="db">${esc(database)}</div>
      <div class="eng">${esc(engine)}${connectionName ? ' · ' + esc(connectionName) : ''}</div>
    </div>
    <input class="filter" id="tocFilter" type="search" placeholder="Filter tables…" autocomplete="off">
    <div id="toc">${toc || '<div class="empty">No objects.</div>'}</div>
  </nav>
  <main class="content">
    <div class="doc-head">
      <h1>${esc(database)}</h1>
      <div class="sub">${esc(engine)}${connectionName ? ' — ' + esc(connectionName) : ''}${genStr ? ' · generated ' + esc(genStr) : ''}</div>
    </div>
    <div class="stats">
      <div class="stat"><div class="n">${fmtNum(schemas.length)}</div><div class="l">Schemas</div></div>
      <div class="stat"><div class="n">${fmtNum(nTables)}</div><div class="l">Tables</div></div>
      <div class="stat"><div class="n">${fmtNum(nViews)}</div><div class="l">Views</div></div>
      <div class="stat"><div class="n">${fmtNum(nCols)}</div><div class="l">Columns</div></div>
      <div class="stat"><div class="n">${fmtNum(nFks)}</div><div class="l">Foreign keys</div></div>
    </div>
    ${diagram}
    ${sections || '<div class="empty">No tables or views to document.</div>'}
    ${analysis}
  </main>
</div>
<script>
  (function () {
    var input = document.getElementById('tocFilter');
    if (!input) return;
    input.addEventListener('input', function () {
      var q = input.value.trim().toLowerCase();
      var items = document.querySelectorAll('#toc li');
      for (var i = 0; i < items.length; i++) {
        var name = items[i].getAttribute('data-name') || '';
        items[i].style.display = !q || name.indexOf(q) !== -1 ? '' : 'none';
      }
      var groups = document.querySelectorAll('#toc .toc-group');
      for (var g = 0; g < groups.length; g++) {
        var vis = groups[g].querySelectorAll('li:not([style*="none"])');
        groups[g].style.display = vis.length ? '' : 'none';
      }
    });
  })();
</script>
</body>
</html>`;
}

/**
 * Trigger a client-side download of the generated HTML documentation.
 * Browser-only (uses Blob + a temporary <a>); returns { success } for callers.
 */
export function downloadDbDocs(model, meta = {}) {
  const html = generateDbHtmlDocs(model, meta);
  const database = meta.database || (model && model.database) || 'database';
  const safe = String(database).replace(/[^\w.-]+/g, '_');
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = `${safe}_docs.html`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
  return { success: true };
}

export default generateDbHtmlDocs;
