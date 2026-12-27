import React, { useState, useMemo } from 'react';
import { useSchema } from '../contexts/SchemaContext';
import styles from './QueryBuilder.module.css';
import { Database, Binary, Copy, SlidersHorizontal, ArrowDownAZ } from 'lucide-react';
import RelationalQueryBuilder from './RelationalQueryBuilder';

// The tool started as a PLC/InfluxDB schema editor; the query builder now serves
// BOTH worlds. Default mode follows context: a live DB connection → the visual
// SQL builder; otherwise the original PLC/Influx model builder. User can switch.
export default function QueryBuilder() {
  const { activeConnection } = useSchema();
  const [mode, setMode] = useState(null); // null = auto
  const effective = mode ?? (activeConnection ? 'db' : 'plc');
  const pill = (active) => ({
    padding: '4px 12px', fontSize: 12, cursor: 'pointer',
    background: active ? 'var(--bg-hover)' : 'transparent',
    color: active ? 'var(--text-main)' : 'var(--text-muted)',
    border: '1px solid var(--border-color)', borderRadius: 'var(--radius-sm)',
  });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '8px 14px', borderBottom: '1px solid var(--border-color)' }}>
        <span style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-dim)' }}>Build for</span>
        <button type="button" style={pill(effective === 'db')} onClick={() => setMode('db')}>Database (SQL)</button>
        <button type="button" style={pill(effective === 'plc')} onClick={() => setMode('plc')}>PLC model (InfluxDB)</button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {effective === 'db' ? <RelationalQueryBuilder /> : <PlcQueryBuilder />}
      </div>
    </div>
  );
}

const defaultFieldConf = () => ({ output: true, aggregate: '', alias: '', criteria: '', sort: '', grouping: false });

function PlcQueryBuilder() {
  const { measurements, rows } = useSchema();
  const [selectedTables, setSelectedTables] = useState({});
  const [fieldConfig, setFieldConfig] = useState({});
  const [joinConfig, setJoinConfig] = useState({});

  // Add/remove tables
  const toggleTable = (id) => {
    setSelectedTables(prev => {
      const isSelected = !prev[id];
      const next = { ...prev, [id]: isSelected };

      setFieldConfig(fc => {
        const nfc = { ...fc };
        if (isSelected) {
          // Turning on: initialize field configs for all its fields
          rows.filter(r => r.sub === id && r.key).forEach(r => {
            const fKey = `${id}.${r.key}`;
            if (!nfc[fKey]) nfc[fKey] = defaultFieldConf();
          });
        } else {
          // Turning off: drop its configs so re-selecting starts from defaults
          Object.keys(nfc).forEach(fKey => {
            if (fKey.startsWith(`${id}.`)) delete nfc[fKey];
          });
        }
        return nfc;
      });
      return next;
    });
  };

  // Reconcile fieldConfig with the live schema, derived during render: keep
  // entries for fields still present on selected tables (preserving grid and
  // SELECT ordering) and add defaults for newly-present fields, so the grid and
  // generated SELECT never reference stale or missing columns — even when the
  // schema changes while tables are selected.
  const effectiveFieldConfig = useMemo(() => {
    const valid = new Set(rows.filter(r => r.key && selectedTables[r.sub]).map(r => `${r.sub}.${r.key}`));
    const next = {};
    for (const fKey of Object.keys(fieldConfig)) {
      if (valid.has(fKey)) next[fKey] = fieldConfig[fKey];
    }
    for (const fKey of valid) {
      if (!next[fKey]) next[fKey] = defaultFieldConf();
    }
    return next;
  }, [rows, selectedTables, fieldConfig]);

  const updateField = (fKey, key, val) => {
    setFieldConfig(prev => ({
      ...prev,
      // A field added by a schema change may not be in state yet — seed defaults.
      [fKey]: { ...(prev[fKey] ?? defaultFieldConf()), [key]: val }
    }));
  };

  const updateJoin = (src, tgt, type) => {
    setJoinConfig(prev => ({
      ...prev,
      [`${src}|${tgt}`]: type
    }));
  };

  // Compile visual grid state into SQL (derived, not state)
  const sqlOutput = useMemo(() => {
    const subs = Object.keys(selectedTables).filter(s => selectedTables[s]);
    if (subs.length === 0) {
      return '-- Select tables to begin visual design';
    }

    // Discover joins
    const fkLinks = [];
    subs.forEach(sub => {
      rows.forEach(r => {
        if (r.sub === sub && r.fk) {
          const tgtT = r.fk.split('.')[0];
          const tgtF = r.fk.split('.')[1] || '';
          if (selectedTables[tgtT] && tgtT !== sub) {
            fkLinks.push({ src: sub, srcKey: r.key, tgt: tgtT, tgtKey: tgtF });
          }
        }
      });
    });

    const activeFields = Object.keys(effectiveFieldConfig)
      .filter(k => selectedTables[k.split('.')[0]])
      .map(k => ({ id: k, sub: k.split('.')[0], key: k.split('.')[1], conf: effectiveFieldConfig[k] }));

    let sql = `-- Auto-compiled by Visual Query Designer\n\n`;

    // Split into connected subsets vs standalone tables
    const linked = {};
    fkLinks.forEach(fk => { linked[fk.src] = true; linked[fk.tgt] = true; });
    const joinedSubs = subs.filter(s => linked[s]);
    const standaloneSubs = subs.filter(s => !linked[s]);

    const buildQuery = (tablesPool, isJoined) => {
      if (tablesPool.length === 0) return '';
      
      // Deterministic, collision-free aliases: a sanitized prefix plus the
      // table's index in the pool. (A random digit could collide for tables
      // sharing a 4-char prefix, producing self-referential joins.)
      const aliases = {};
      tablesPool.forEach((t, i) => {
        const prefix = t.replace(/[^a-z0-9]/gi, '').substring(0, 4) || 't';
        aliases[t] = `${prefix}_${i}`;
      });

      const poolFields = activeFields.filter(f => tablesPool.includes(f.sub));
      const selects = [];
      const wheres = [];
      const havings = [];
      const groups = [];
      const orderBys = [];

      poolFields.forEach(f => {
        const alias = aliases[f.sub];
        const rawCol = `${alias}.${f.key}`;
        const expr = f.conf.aggregate ? `${f.conf.aggregate}(${rawCol})` : rawCol;
        const selector = f.conf.alias ? `${expr} AS ${f.conf.alias}` : expr;

        if (f.conf.output) selects.push(`  ${selector}`);
        // Aggregate predicates belong in HAVING, not WHERE.
        if (f.conf.criteria) {
          if (f.conf.aggregate) havings.push(`${expr} ${f.conf.criteria}`);
          else wheres.push(`${rawCol} ${f.conf.criteria}`);
        }
        if (f.conf.grouping && !f.conf.aggregate) groups.push(rawCol);
        if (f.conf.sort) orderBys.push(`${expr} ${f.conf.sort}`);
      });

      if (selects.length === 0) selects.push('  *');

      let q = `SELECT\n${selects.join(',\n')}\nFROM ${tablesPool[0]} ${aliases[tablesPool[0]]}\n`;

      if (isJoined) {
        fkLinks.forEach(fk => {
          if (!tablesPool.includes(fk.src) || !tablesPool.includes(fk.tgt)) return;
          // Skip FK refs that name only a table with no column part, which would
          // otherwise emit a dangling `ON a.k = b.` (invalid SQL).
          if (!fk.tgtKey) return;
          const joinType = joinConfig[`${fk.src}|${fk.tgt}`] || 'LEFT JOIN';
          q += `${joinType} ${fk.tgt} ${aliases[fk.tgt]} ON ${aliases[fk.src]}.${fk.srcKey} = ${aliases[fk.tgt]}.${fk.tgtKey}\n`;
        });
      }

      if (wheres.length > 0) q += `WHERE ${wheres.join(' AND ')}\n`;
      if (groups.length > 0) q += `GROUP BY ${groups.join(', ')}\n`;
      if (havings.length > 0) q += `HAVING ${havings.join(' AND ')}\n`;
      if (orderBys.length > 0) q += `ORDER BY ${orderBys.join(', ')}\n`;
      
      return q + ';\n\n';
    };

    if (joinedSubs.length > 0) {
      sql += `-- ═══ Connected Schema Query ═══\n`;
      sql += buildQuery(joinedSubs, true);
    }

    standaloneSubs.forEach(sub => {
      sql += `-- ═══ Standalone Query: ${sub} ═══\n`;
      sql += buildQuery([sub], false);
    });

    return sql;
  }, [selectedTables, effectiveFieldConfig, joinConfig, rows]);

  // Derived state for the grid
  const gridFields = Object.keys(effectiveFieldConfig)
    .filter(k => selectedTables[k.split('.')[0]])
    .map(k => ({ id: k, sub: k.split('.')[0], key: k.split('.')[1], conf: effectiveFieldConfig[k] }));

  const fkLinks = [];
  Object.keys(selectedTables).forEach(sub => {
    if (!selectedTables[sub]) return;
    rows.forEach(r => {
      if (r.sub === sub && r.fk) {
        const tgtT = r.fk.split('.')[0];
        if (selectedTables[tgtT] && tgtT !== sub) {
          fkLinks.push({ src: sub, tgt: tgtT });
        }
      }
    });
  });

  return (
    <div className={styles.container}>
      {/* LEFT: Schema Tables */}
      <div className={styles.leftPanel}>
        <div className={styles.panelHeader}><Database size={13} /> Schema Tables</div>
        <div className={styles.tableList}>
          {measurements.map(m => {
            const isSelected = selectedTables[m.id];
            const fieldCount = rows.filter(r => r.sub === m.id).length;
            return (
              <div key={m.id} className={`${styles.tableItem} ${isSelected ? styles.selected : ''}`} onClick={() => toggleTable(m.id)}>
                {m.label} <span className={styles.count}>({fieldCount})</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* CENTER: Visual Query Designer Grid */}
      <div className={styles.centerPanel}>
        <div className={styles.panelHeader}><SlidersHorizontal size={13} /> Query Designer Worksheet</div>
        
        {fkLinks.length > 0 && (
          <div className={styles.joinTopBar}>
            <span className={styles.joinLabel}>Active Relationships</span>
            {fkLinks.map((fk, i) => {
              const jKey = `${fk.src}|${fk.tgt}`;
              const val = joinConfig[jKey] || 'LEFT JOIN';
              return (
                <div key={i} className={styles.joinPair}>
                  <span className={styles.joinTableName}>{fk.src}</span>➔<span className={styles.joinTableName}>{fk.tgt}</span>
                  <select className={styles.select} value={val} onChange={(e) => updateJoin(fk.src, fk.tgt, e.target.value)}>
                    <option value="LEFT JOIN">Left Join</option>
                    <option value="INNER JOIN">Inner Join</option>
                    <option value="RIGHT JOIN">Right Join</option>
                    <option value="FULL JOIN">Full Join</option>
                  </select>
                </div>
              );
            })}
          </div>
        )}

        {gridFields.length === 0 ? (
          <div className={styles.emptyGrid}>
            <SlidersHorizontal size={20} />
            <span>Select a table from the left panel to begin visual design.</span>
          </div>
        ) : (
          <div className={styles.gridWrapper}>
            <table className={styles.queryGrid}>
              <thead>
                <tr>
                  <th>Column</th>
                  <th>Output</th>
                  <th>Aggregate</th>
                  <th>Alias (AS)</th>
                  <th>Sort</th>
                  <th>Criteria (WHERE)</th>
                  <th>Group</th>
                </tr>
              </thead>
              <tbody>
                {gridFields.map(f => (
                  <tr key={f.id} className={f.conf.output ? styles.rowActive : styles.rowInactive}>
                    <td className={styles.colCell}>
                      <span className={styles.colCellPrefix}>{f.sub}.</span>{f.key}
                    </td>
                    <td>
                      <input type="checkbox" checked={f.conf.output} onChange={(e) => updateField(f.id, 'output', e.target.checked)} />
                    </td>
                    <td>
                      <select className={styles.select} value={f.conf.aggregate} onChange={(e) => updateField(f.id, 'aggregate', e.target.value)}>
                        <option value="">(None)</option>
                        <option value="COUNT">COUNT</option>
                        <option value="SUM">SUM</option>
                        <option value="MIN">MIN</option>
                        <option value="MAX">MAX</option>
                        <option value="AVG">AVG</option>
                      </select>
                    </td>
                    <td>
                      <input className={styles.input} placeholder="alias_name" value={f.conf.alias} onChange={(e) => updateField(f.id, 'alias', e.target.value)} />
                    </td>
                    <td>
                      <select className={styles.select} value={f.conf.sort} onChange={(e) => updateField(f.id, 'sort', e.target.value)}>
                        <option value="">Unsorted</option>
                        <option value="ASC">Ascending</option>
                        <option value="DESC">Descending</option>
                      </select>
                    </td>
                    <td>
                      <input className={styles.input} placeholder="e.g. > 100" value={f.conf.criteria} onChange={(e) => updateField(f.id, 'criteria', e.target.value)} />
                    </td>
                    <td>
                      <input type="checkbox" checked={f.conf.grouping} onChange={(e) => updateField(f.id, 'grouping', e.target.checked)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* RIGHT: Generated SQL */}
      <div className={styles.rightPanel}>
        <div className={styles.panelHeader}>
          <Binary size={13} /> Live Compilation
          <button className="btn" onClick={() => navigator.clipboard.writeText(sqlOutput)} style={{marginLeft:'auto'}}><Copy size={13}/> Copy</button>
        </div>
        <pre className={styles.sqlOutput}>{sqlOutput}</pre>
      </div>
    </div>
  );
}
