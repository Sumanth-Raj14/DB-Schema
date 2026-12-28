// Shared base-type ladder for every exporter in this folder.
//
// Two worlds feed these exporters:
//   • the PLC register model — columns carry `dtype` (u16/i32/f32/bit0…) + `itype`
//   • a live SQL database    — columns carry a real `sqlType` ('varchar(120)',
//                              'numeric(10,2)', 'timestamptz'…)
//
// The PLC vocabulary is entirely numeric, so it cannot express text, dates or
// JSON. When `sqlType` is present it therefore WINS: that is the only way an
// export from a live database can carry honest types. Without it the original
// PLC ladder applies unchanged, so existing behaviour is byte-identical.

/** Canonical bases. The first four are the historical set — never renumber them. */
export const BASES = [
  'int', 'bigint', 'float', 'boolean',
  'decimal', 'string', 'text', 'date', 'datetime', 'time', 'uuid', 'json', 'binary',
];

/**
 * Map a real SQL type name to a canonical base, or null when unrecognised
 * (the caller then falls back to the PLC ladder rather than guessing).
 * Matched longest-concept-first: 'timestamp' before 'time', 'bigint' before 'int'.
 */
export function sqlBase(sqlType) {
  const t = String(sqlType || '').trim().toLowerCase().replace(/\(\s*'.*/s, '');   // not the labels of an enum('…')
  if (!t) return null;

  if (/^(bool|boolean|bit)$/.test(t) || /\bboolean\b/.test(t)) return 'boolean';
  if (/uuid|uniqueidentifier|guid/.test(t)) return 'uuid';
  if (/json|jsonb/.test(t)) return 'json';
  if (/bytea|blob|binary|varbinary|image/.test(t)) return 'binary';
  // timestamp/datetime must beat the bare 'date' and 'time' checks below.
  if (/timestamp|datetime|datetimeoffset/.test(t)) return 'datetime';
  if (/\bdate\b/.test(t)) return 'date';
  if (/\btime\b/.test(t)) return 'time';
  // Exact decimals before floats — money must never become a float.
  if (/numeric|decimal|money|smallmoney/.test(t)) return 'decimal';
  if (/double|float|real|number/.test(t)) return 'float';
  if (/bigint|int8|bigserial/.test(t)) return 'bigint';
  if (/smallint|tinyint|mediumint|integer|int4|int2|serial|\bint\b/.test(t)) return 'int';
  if (/text|clob|ntext|xml/.test(t)) return 'text';
  if (/char|varchar|nvarchar|string|enum|citext|inet|cidr|macaddr/.test(t)) return 'string';
  return null;
}

/**
 * Base type for one column row. `sqlType` (live database) wins; otherwise the
 * original PLC ladder runs exactly as it always has.
 */
export function baseType(row) {
  const r = row || {};
  if (r.sqlType) {
    const b = sqlBase(r.sqlType);
    if (b) return b;
  }
  if (r.itype === 'float') return 'float';
  if (String(r.dtype || '').toLowerCase().startsWith('bit')) return 'boolean';
  if (r.dtype === 'i32' || r.dtype === 'u32') return 'bigint';
  return 'int';
}
