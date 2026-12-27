#!/usr/bin/env node
// Synthetic schema generator for performance benchmarking.
// Emits a model in the app's exact { measurements, rows, config } shape so it can be
// loaded via the import-schema flow or injected into localStorage.
//
// Usage:
//   node scripts/benchmark/generate-schema.mjs <tables> [colsPerTable] [fkRatio]
//   node scripts/benchmark/generate-schema.mjs 1000 12 0.3 > bench-1000.json
//
// Args:
//   tables        number of measurements (tables) to generate        (default 100)
//   colsPerTable  columns (rows) per table                            (default 10)
//   fkRatio       fraction of tables that get one FK to another table (default 0.3)

const tables = parseInt(process.argv[2] || '100', 10);
const cols = parseInt(process.argv[3] || '10', 10);
const fkRatio = parseFloat(process.argv[4] || '0.3');

const SWATCHES = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];
const DTYPES = ['i16', 'u16', 'i32', 'u32', 'f32', 'bit0'];
const ITYPES = ['integer', 'integer', 'integer', 'integer', 'float', 'integer'];

// Deterministic PRNG (seeded) so runs are reproducible without Math.random nondeterminism.
let seed = 1234567;
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

const measurements = [];
const rows = [];

for (let t = 0; t < tables; t++) {
  const id = `tbl_${t}`;
  measurements.push({
    id,
    label: `Table ${t}`,
    color: SWATCHES[t % SWATCHES.length],
    regStart: String(t * 100),
    regEnd: String(t * 100 + cols),
  });

  // First column is a PK id.
  rows.push({
    sub: id, key: 'id', reg: String(t * 100), off: '', w: '1W',
    dtype: 'u32', itype: 'integer', pk: true, nn: true, uq: false,
    ai: true, fk: '', chk: '', def: '', tag: false, desc: 'primary key',
  });

  for (let c = 1; c < cols; c++) {
    const di = Math.floor(rand() * DTYPES.length);
    rows.push({
      sub: id, key: `col_${c}`, reg: String(t * 100 + c), off: '', w: '1W',
      dtype: DTYPES[di], itype: ITYPES[di],
      pk: false, nn: rand() > 0.5, uq: false, ai: false,
      // Give ~fkRatio of tables an FK on col_1 pointing at a prior table's id.
      fk: (c === 1 && t > 0 && rand() < fkRatio) ? `tbl_${Math.floor(rand() * t)}.id` : '',
      chk: '', def: '', tag: rand() < 0.15, desc: '',
    });
  }
}

const model = {
  measurements,
  rows,
  config: { bucket: 'plc', org: 'blackbox', tags: 'plc_ip,plc_port' },
  _meta: { generatedTables: tables, colsPerTable: cols, totalRows: rows.length },
};

process.stdout.write(JSON.stringify(model));
process.stderr.write(`Generated ${tables} tables × ${cols} cols = ${rows.length} fields\n`);
