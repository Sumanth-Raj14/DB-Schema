/**
 * aiSql.js — natural-language → SQL for the connected database.
 *
 * Pure helpers (framework-free, unit-tested): serialize the live relational
 * schema into a compact prompt context, build the chat messages, and extract a
 * runnable SQL statement from the model's reply. The actual model call goes
 * through the existing server AI proxy (api.aiChat).
 */

import { allTables } from './relationalModel.js';

// Map a connection engine to a SQL dialect label the model should target.
const DIALECT = {
  postgresql: 'PostgreSQL', timescaledb: 'PostgreSQL', cockroachdb: 'PostgreSQL',
  yugabytedb: 'PostgreSQL', redshift: 'Amazon Redshift (PostgreSQL)', 'aurora-postgresql': 'PostgreSQL',
  mysql: 'MySQL', mariadb: 'MariaDB', 'aurora-mysql': 'MySQL',
  mssql: 'SQL Server (T-SQL)', synapse: 'Azure Synapse (T-SQL)',
  sqlite: 'SQLite',
};
export const dialectFor = (engine) => DIALECT[engine] || engine || 'SQL';

export const SQL_SYSTEM =
  'You are an expert SQL assistant embedded in a database tool. Given a database schema and a ' +
  'natural-language request, return ONE correct, runnable SQL query for the specified dialect. ' +
  'Rules: use only tables and columns that exist in the schema; qualify columns when ambiguous; ' +
  'prefer explicit JOINs using the foreign keys shown; default to read-only SELECTs unless the user ' +
  'clearly asks to modify data; never invent columns. Respond with the SQL inside a single ```sql ' +
  'code block, optionally followed by one short sentence explaining it.';

/**
 * Compact, token-efficient schema description for the prompt.
 * @param {RelationalSchema} model
 * @param {Object} [opts] { schema } — restrict to one namespace; default all.
 */
export function serializeSchemaForAI(model, opts = {}) {
  const tables = allTables(model).filter((t) => !opts.schema || t.schema === opts.schema);
  const multi = model.schemas.length > 1;
  const lines = tables.map((t) => {
    const qn = multi ? `${t.schema}.${t.name}` : t.name;
    const cols = t.columns.map((c) => {
      const flags = [c.isPk && 'PK', c.isFk && 'FK', c.isUnique && 'UQ', !c.nullable && 'NN'].filter(Boolean);
      return `${c.name} ${c.type}${flags.length ? ' [' + flags.join(',') + ']' : ''}`;
    }).join(', ');
    const fks = t.foreignKeys.map((fk) => {
      const ref = multi && fk.refSchema ? `${fk.refSchema}.${fk.refTable}` : fk.refTable;
      return `${fk.columns.join(',')} -> ${ref}(${fk.refColumns.join(',')})`;
    });
    const kind = t.kind === 'table' ? 'TABLE' : t.kind === 'materialized_view' ? 'MATVIEW' : 'VIEW';
    return `${kind} ${qn} (${cols})` + (fks.length ? `\n  FK: ${fks.join('; ')}` : '');
  });
  return lines.join('\n');
}

/**
 * Build the {system, messages} payload for api.aiChat.
 * @param {Object} args { question, model, schema, engine }
 */
export function buildSqlMessages({ question, model, schema, engine }) {
  const dialect = dialectFor(engine || model.engine);
  const ctx = serializeSchemaForAI(model, { schema });
  const system = `${SQL_SYSTEM}\n\nDialect: ${dialect}.\nDatabase: ${model.database}.\n\nSchema:\n${ctx}`;
  return { system, messages: [{ role: 'user', content: String(question || '').trim() }] };
}

export const EXPLAIN_SYSTEM =
  'You are a database expert. Given a schema, explain what the database models in clear, ' +
  'concise markdown: its overall purpose, the main entities and how they relate (follow the ' +
  'foreign keys), and any notable design choices. Use short headings and bullet points. Do not ' +
  'invent tables or columns beyond the schema provided. Keep it under ~250 words.';

/** Build the {system, messages} payload for a plain-English schema explanation. */
export function buildExplainMessages({ model, schema }) {
  const ctx = serializeSchemaForAI(model, { schema });
  const system = `${EXPLAIN_SYSTEM}\n\nDatabase: ${model.database}.\n\nSchema:\n${ctx}`;
  return { system, messages: [{ role: 'user', content: 'Explain what this database is for and how the tables relate.' }] };
}

export const QUERY_EXPLAIN_SYSTEM =
  'You are a patient SQL teacher. Explain the given SQL query in plain English for a beginner. ' +
  'Walk through what each clause does in the order the database evaluates them (FROM/JOIN, WHERE, ' +
  'GROUP BY, HAVING, SELECT, ORDER BY, LIMIT), then state in one line what the result set represents, ' +
  'and add one short tip or gotcha if relevant. Use concise markdown: a one-sentence summary followed ' +
  'by a compact bulleted breakdown. Under ~180 words. Do not rewrite or "improve" the query.';

/** Build the {system, messages} payload to explain a specific SQL query in plain English.
 * schemaText (optional) is compact schema context so the explanation can name real columns. */
export function buildQueryExplainMessages({ sql, engine, schemaText } = {}) {
  const dialect = dialectFor(engine);
  const system = `${QUERY_EXPLAIN_SYSTEM}\n\nDialect: ${dialect}.` +
    (schemaText ? `\n\nSchema (for reference):\n${schemaText}` : '');
  return { system, messages: [{ role: 'user', content: 'Explain this SQL query:\n\n```sql\n' + String(sql || '').trim() + '\n```' }] };
}

/**
 * Build the {system, messages} payload to rewrite a query for another engine.
 * Used where one side has no SQL, so no rule-based translation is possible.
 * `from` and `to` are { label, form }: form says what a query looks like there.
 */
export function buildTranslateMessages({ sql, from, to, schemaText }) {
  const side = (x) => `${x.label}${x.form ? `, written as ${x.form}` : ' SQL'}`;
  const system = 'You translate database queries. Give a query that returns the same data on the target. ' +
    'Reply with exactly one fenced code block holding only the query, then at most three bullet points starting with "- " ' +
    'on anything that has no equivalent or that you had to assume. No other text.\n\n' +
    `Source: ${side(from)}.\nTarget: ${side(to)}.` + (schemaText ? `\n\nSource tables:\n${schemaText}` : '');
  return { system, messages: [{ role: 'user', content: '```\n' + String(sql || '').trim() + '\n```' }] };
}

/** The query and the remarks in a reply to buildTranslateMessages. */
export function readTranslation(reply) {
  const text = String(reply || '');
  const block = text.match(/```[\w+-]*[ \t]*\r?\n?([\s\S]*?)```/);
  const rest = block ? text.replace(block[0], '') : '';
  return { sql: block ? block[1].trim() : '', notes: [...rest.matchAll(/^\s*[-*]\s+(.+)$/gm)].map((m) => m[1].trim()) };
}

/**
 * Extract a runnable SQL statement from a model reply.
 * Prefers a ```sql fenced block, then any fenced block, then a heuristic.
 * @returns {string} SQL (may be empty if nothing usable found)
 */
export function extractSql(reply) {
  if (!reply) return '';
  const text = String(reply);
  const sqlFence = text.match(/```sql\s*([\s\S]*?)```/i);
  if (sqlFence) return sqlFence[1].trim();
  const anyFence = text.match(/```\s*([\s\S]*?)```/);
  if (anyFence && /\b(select|with|insert|update|delete|create|alter)\b/i.test(anyFence[1])) return anyFence[1].trim();
  // No fence: if the whole reply reads like SQL, take it; else pull the SQL-looking tail.
  const trimmed = text.trim();
  if (/^\s*(select|with|insert|update|delete|create|alter)\b/i.test(trimmed)) return trimmed;
  const m = trimmed.match(/((?:select|with|insert|update|delete|create|alter)\b[\s\S]*?;)/i);
  return m ? m[1].trim() : '';
}

/** True when a statement only reads data (safe to run against a read-only session). */
export function isReadOnlySql(sql) {
  return /^\s*(select|with|explain|pragma|show|describe)\b/i.test(String(sql || ''));
}
