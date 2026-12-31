import React, { useMemo } from 'react';
import { useSchema } from '../contexts/SchemaContext';
import styles from './PropertiesPanel.module.css';
import { handoff } from './handoff';
import { Info, Layers, Hash } from 'lucide-react';

/* ------------------------------------------------------------------ */
/*  Dtype color helpers                                                */
/* ------------------------------------------------------------------ */

const DTYPE_COLORS = {
  u16:  { fg: 'var(--tint-blue-text)' },
  i16:  { fg: 'var(--tint-blue-text)' },
  u32:  { fg: 'var(--tint-blue-text)' },
  i32:  { fg: 'var(--tint-blue-text)' },
  f32:  { fg: 'var(--tint-orange-text)' },
  bit:  { fg: 'var(--tint-green-text)' }
};

function dtypeColor(dtype) {
  if (!dtype) return DTYPE_COLORS.u16;
  const lower = dtype.toLowerCase();
  if (lower.startsWith('bit')) return DTYPE_COLORS.bit;
  return DTYPE_COLORS[lower] || DTYPE_COLORS.u16;
}

function itypeColor(itype) {
  if (itype === 'float')   return { fg: 'var(--tint-orange-text)' };
  if (itype === 'string')  return { fg: 'var(--tint-green-text)' };
  if (itype === 'boolean') return { fg: 'var(--tint-blue-text)' };
  return { fg: 'var(--tint-blue-text)' };
}

/* ------------------------------------------------------------------ */
/*  Sample value for LP preview                                        */
/* ------------------------------------------------------------------ */

function sampleValue(itype) {
  switch (itype) {
    case 'float':   return '0.000';
    case 'string':  return '"sample"';
    case 'boolean': return 'false';
    default:        return '0i';
  }
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export default function PropertiesPanel() {
  const {
    selectedSub,
    selectedField,
    setSelectedField,
    measurements,
    rows,
    config,
    SWATCHES,
    updateMeasurement,
    setActiveModal
  } = useSchema();

  /* ---- derived data ---- */

  const measurement = useMemo(
    () => measurements.find(m => m.id === selectedSub),
    [measurements, selectedSub]
  );

  const measurementRows = useMemo(
    () => rows.filter(r => r.sub === selectedSub),
    [rows, selectedSub]
  );

  const fieldRow = useMemo(() => {
    if (!selectedField) return null;
    return rows.find(
      r => r.sub === selectedField.sub && r.key === selectedField.key
    ) || null;
  }, [rows, selectedField]);

  const tags = useMemo(() => {
    if (!config || !config.tags) return [];
    return config.tags
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);
  }, [config]);

  /* ---- LP builders ---- */

  function buildMeasurementLP() {
    const tagStr = tags.map((t, i) => `${t}=${i === 0 ? '...' : '4000'}`).join(',');
    const fields = measurementRows.slice(0, 5);
    const fieldStr = fields
      .map(r => `${r.key}=${sampleValue(r.itype)}`)
      .join(',\n  ');
    let lp = `${selectedSub},${tagStr}\n  ${fieldStr}\n  <timestamp_ns>`;
    if (measurementRows.length > 5) {
      lp += `\n\n# ... and ${measurementRows.length - 5} more fields.`;
    }
    return lp;
  }

  function buildFieldLP() {
    if (!fieldRow) return '';
    const tagStr = tags.map((t, i) => `${t}=${i === 0 ? '...' : '4000'}`).join(',');
    return `${fieldRow.sub},${tagStr} ${fieldRow.key}=${sampleValue(fieldRow.itype)} <timestamp_ns>`;
  }

  /* ---- copy helper ---- */

  function copyToClipboard(text) {
    navigator.clipboard.writeText(text).catch(() => {});
  }

  /* ================================================================ */
  /*  Render: nothing selected                                         */
  /* ================================================================ */

  if (selectedSub === 'all' && !selectedField) {
    return (
      <aside className={styles.panel}>
        <div className={styles.header}>
          <Info size={12} />
          <span>Properties</span>
        </div>
        <div className={styles.body}>
          <div className={styles.empty}>
            <Info size={20} />
            <div className={styles.emptyTitle}>Nothing selected</div>
            <div>Select a measurement or field to view its properties.</div>
          </div>
        </div>
      </aside>
    );
  }

  /* ================================================================ */
  /*  Render: field selected                                           */
  /* ================================================================ */

  if (selectedField && fieldRow) {
    const dc = dtypeColor(fieldRow.dtype);
    const ic = itypeColor(fieldRow.itype);
    const parentMeas = measurements.find(m => m.id === fieldRow.sub);
    const parentColor = parentMeas ? parentMeas.color : '#64748b';
    const lpText = buildFieldLP();

    return (
      <aside className={styles.panel}>
        <div className={styles.header}>
          <Hash size={12} />
          <span>Field</span>
          <button
            className={styles.closeBtn}
            onClick={() => setSelectedField(null)}
            title="Deselect field"
          >
            &times;
          </button>
        </div>

        <div className={styles.body}>
          {/* Field Key */}
          <div className={styles.label}>Field Key</div>
          <div className={`${styles.value} ${styles.mono} ${styles.fieldKey}`}>
            {fieldRow.key}
          </div>

          {/* Measurement */}
          <div className={styles.label}>Measurement</div>
          <div className={styles.value} style={{ color: parentColor }}>
            {fieldRow.sub}
          </div>

          {/* Register + Offset */}
          <div className={styles.label}>Register</div>
          <div className={`${styles.value} ${styles.mono}`}>
            {fieldRow.reg || '\u2014'}{' '}
            <span className={styles.dim}>(offset {fieldRow.off})</span>
          </div>

          {/* PLC Dtype */}
          <div className={styles.label}>PLC Dtype</div>
          <div>
            <span
              className={styles.tag}
              style={{ color: dc.fg }}
            >
              {fieldRow.dtype}
            </span>
          </div>

          {/* InfluxDB Type */}
          <div className={styles.label}>InfluxDB Type</div>
          <div>
            <span
              className={styles.tag}
              style={{ color: ic.fg }}
            >
              {fieldRow.itype}
            </span>
          </div>

          {/* Width */}
          <div className={styles.label}>Width</div>
          <div className={`${styles.value} ${styles.mono}`}>
            {fieldRow.w}
          </div>

          <hr className={styles.divider} />

          {/* Description */}
          <div className={styles.label}>Description</div>
          <div className={styles.desc}>
            {fieldRow.desc || <span className={styles.dim}>No description</span>}
          </div>

          <hr className={styles.divider} />

          {/* LP snippet */}
          <div className={styles.label}>Line Protocol Field</div>
          <div
            className={styles.lp}
            onClick={() => copyToClipboard(lpText)}
            title="Click to copy"
          >
            {lpText}
          </div>
          <div className={styles.hint}>Click to copy</div>
        </div>
      </aside>
    );
  }

  /* ================================================================ */
  /*  Render: measurement selected                                     */
  /* ================================================================ */

  if (selectedSub !== 'all' && measurement) {
    const regRange =
      measurement.regStart && measurement.regEnd
        ? `${measurement.regStart} \u2013 ${measurement.regEnd}`
        : measurement.regStart || '\u2014';
    const lpText = buildMeasurementLP();

    return (
      <aside className={styles.panel}>
        <div className={styles.header}>
          <Layers size={12} color={measurement.color} />
          <span>Measurement</span>
        </div>

        <div className={styles.body}>
          {/* Name */}
          <div className={styles.measName}>
            <span
              className={styles.dot}
              style={{ background: measurement.color }}
            />
            {measurement.label}
          </div>

          {/* Register range */}
          <div className={styles.label}>Register Range</div>
          <div className={`${styles.value} ${styles.mono}`}>{regRange}</div>

          {/* Field count */}
          <div className={styles.label}>Fields</div>
          <div className={styles.value}>{measurementRows.length}</div>

          <hr className={styles.divider} />

          {/* Color picker */}
          <div className={styles.label}>Color</div>
          <div className={styles.swatchGrid}>
            {SWATCHES.map(c => (
              <div
                key={c}
                className={`${styles.swatch} ${
                  c === measurement.color ? styles.swatchActive : ''
                }`}
                style={{ background: c }}
                onClick={() => updateMeasurement(selectedSub, { color: c })}
              />
            ))}
          </div>

          <hr className={styles.divider} />

          {/* Tags */}
          <div className={styles.label}>InfluxDB Tags</div>
          <div className={styles.tagsRow}>
            {tags.map(t => (
              <span key={t} className={styles.tagPill}>
                {t}
              </span>
            ))}
          </div>

          <hr className={styles.divider} />

          {/* LP preview */}
          <div className={styles.label}>Sample Line Protocol</div>
          <div
            className={styles.lp}
            onClick={() => copyToClipboard(lpText)}
            title="Click to copy"
          >
            {lpText}
          </div>
          <div className={styles.hint}>Click to copy</div>

          <hr className={styles.divider} />

          {/* Edit link */}
          <div
            className={styles.editLink}
            onClick={() => {
              handoff.editMeasurementId = selectedSub;
              setActiveModal('editMeasurement');
            }}
          >
            Edit Measurement...
          </div>
        </div>
      </aside>
    );
  }

  /* ---- fallback (shouldn't normally happen) ---- */
  return (
    <aside className={styles.panel}>
      <div className={styles.header}>
        <Info size={12} />
        <span>Properties</span>
      </div>
      <div className={styles.body}>
        <div className={styles.empty}>
          <Info size={20} />
          <div className={styles.emptyTitle}>Nothing selected</div>
          <div>Select a measurement or field to view its properties.</div>
        </div>
      </div>
    </aside>
  );
}
