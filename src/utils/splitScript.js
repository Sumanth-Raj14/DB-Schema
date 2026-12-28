/**
 * splitScript.js — the pieces of a script, split the way the engine's own client
 * splits one.
 *
 * splitStatements reads standard SQL. A mysqldump file is not that: it escapes
 * with backslashes, comments with #, changes the separator with DELIMITER lines,
 * and puts whole statements inside executable comments, which look like nothing
 * to run. SQL Server runs batches, and a variable lives as long as its batch.
 */
import { maskLiteralsStrict, LEXING } from './readOnlySql.js';
import { splitStatements } from './sqlInspect.js';

/** @returns {string[]} what to send, one call each. `kind` is the wire kind. */
export function splitScript(sql, kind) {
  if (kind === 'mysql') return splitMysqlScript(sql);
  if (kind === 'mssql') return splitTsqlScript(sql);
  return splitStatements(String(sql ?? '')).filter((s) => s.masked.trim()).map((s) => s.text.trim());
}

// What only means something together with the statements around it.
const ONE_BATCH = /\b(?:DECLARE|(?:CREATE|ALTER)\s+(?:PROC|PROCEDURE|FUNCTION|TRIGGER)|CREATE\s+OR\s+ALTER|BEGIN(?!\s+(?:TRAN|DISTRIBUTED)))\b|(?:^|;)\s*(?:IF|WHILE)\b|(?<![\w@$])#\w/i;

function splitTsqlScript(sql) {
  const src = String(sql ?? '');
  const { masked } = maskLiteralsStrict(src, LEXING.mssql);
  const out = [];
  let start = 0;
  for (const go of masked.matchAll(/^[ \t]*GO(?:[ \t]+(\d+))?[ \t]*;?[ \t]*\r?$/gim)) {
    if (masked.slice(start, go.index).trim()) out.push(...Array(Math.min(Number(go[1] ?? 1), 1000)).fill(src.slice(start, go.index).trim()));
    start = go.index + go[0].length;
  }
  if (start === 0 && !ONE_BATCH.test(masked)) return splitScript(src);
  if (masked.slice(start).trim()) out.push(src.slice(start).trim());
  return out;
}

const EXECUTABLE = /^(?:\s|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*(?!M?!)[\s\S]*?\*\/)*\/\*M?!/;

/** @returns {string[]} the statements, without separators, DELIMITER lines and comment-only pieces */
function splitMysqlScript(sql) {
  const src = String(sql ?? '');
  const { masked } = maskLiteralsStrict(src, LEXING.mysql);
  const out = [];
  let start = 0;
  const push = (end) => {
    const text = src.slice(start, end).trim();
    if (masked.slice(start, end).trim() || EXECUTABLE.test(text)) out.push(text);
  };
  let delimiter = ';';
  const command = /^[ \t]*DELIMITER[ \t]+(\S+).*$/gim;
  let next = command.exec(masked);
  for (;;) {
    const at = masked.indexOf(delimiter, start);
    if (next && (at === -1 || next.index < at)) {
      push(next.index);
      start = next.index + next[0].length;
      delimiter = next[1];
      next = command.exec(masked);
    } else if (at === -1) {
      push(src.length);
      return out;
    } else {
      push(at);
      start = at + delimiter.length;
    }
  }
}
