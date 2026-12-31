/**
 * oracleStandIn.mjs — stands in for the `oracledb` package. It is NOT Oracle: it
 * proves the statements the app sends and how their rows are read. What it keeps
 * of Oracle is the rule that bit: a column name that is not quoted comes back in
 * capitals.
 *
 * `oracle.answers` is a list of [pattern, rows], each row an array of values in the
 * order the statement selects them; `oracle.fail` may throw for a statement.
 */
export const oracle = { ran: [], answers: [], fail: () => null };

/** The keys Oracle would give the rows of this SELECT. */
export function columnNames(sql) {
  const list = sql.slice(sql.search(/select/i) + 6).replace(/^\s*DISTINCT/i, '');
  const parts = [''];
  let depth = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "'") {   // a string, commas and all
      const end = list.indexOf("'", i + 1);
      parts[parts.length - 1] += list.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (depth === 0 && /^\sFROM\s/i.test(list.slice(i, i + 6))) break;
    if (depth === 0 && ch === ',') parts.push('');
    else parts[parts.length - 1] += ch;
  }
  return parts.map((p) => /"([^"]+)"\s*$/.exec(p)?.[1] ?? /([\w#$]+)\s*$/.exec(p)[1].toUpperCase());
}

export default {
  OUT_FORMAT_OBJECT: 4002,
  async getConnection() {
    return {
      async execute(sql) {
        oracle.ran.push(sql);
        const refused = oracle.fail(sql);
        if (refused) throw new Error(refused);
        const rows = oracle.answers.find(([pattern]) => pattern.test(sql))?.[1];
        if (!rows) return { rows: [], metaData: [], rowsAffected: undefined };
        const names = columnNames(sql);
        return { rows: rows.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? null]))), metaData: names.map((name) => ({ name })) };
      },
      async close() {},
      async break() {},
    };
  },
};
