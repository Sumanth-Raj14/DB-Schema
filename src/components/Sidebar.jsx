import React, { useEffect, useRef, useState } from 'react';
import { useSchema } from '../contexts/SchemaContext';
import styles from './Sidebar.module.css';
import anime from 'animejs';
import { setEditMeasurementId } from './editMeasurement';

export default function Sidebar() {
  const {
    measurements,
    selectedSub, setSelectedSub,
    rows, config,
    setActiveModal,
  } = useSchema();

  const listRef = useRef(null);
  const [filter, setFilter] = useState('');

  const q = filter.trim().toLowerCase();
  const visible = q
    ? measurements.filter(m => `${m.label || ''} ${m.id}`.toLowerCase().includes(q))
    : measurements;

  const OBJ_BADGE = { view: 'VIEW', matview: 'MVIEW', procedure: 'PROC', function: 'FUNC', trigger: 'TRIG' };

  /* ── Staggered slide-in animation on mount / count change ── */
  useEffect(() => {
    if (listRef.current) {
      anime({
        targets: listRef.current.children,
        translateX: [-20, 0],
        opacity: [0, 1],
        duration: 800,
        delay: anime.stagger(50),
        easing: 'easeOutElastic(1, .8)'
      });
    }
  }, [measurements.length]);

  /* ── Helpers ── */

  const handleSelect = (id) => setSelectedSub(id);

  const handleContextMenu = (e, mId) => {
    e.preventDefault();
    setEditMeasurementId(mId);
    setActiveModal('editMeasurement');
  };

  const fieldCount = (sub) =>
    rows.filter(r => (sub === 'all' ? true : r.sub === sub)).length;

  const totalFields = rows.length;

  const tagList = config.tags
    ? (typeof config.tags === 'string' ? config.tags.split(',') : config.tags)
        .map(t => t.trim())
        .filter(Boolean)
    : [];

  /* ── Render ── */
  return (
    <aside className={styles.sidebar}>

      {/* ── Header ── */}
      <div className={styles.header}>
        <div className={styles.title}>BLACKBOX FACTORIES</div>
        <div className={styles.subtitle}>Database Workbench &mdash; PLC model</div>
      </div>

      {/* ── Section label ── */}
      <div className={styles.sectionTitle}>MEASUREMENTS</div>

      {/* ── Filter / search ── */}
      <input
        type="search"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter tables…"
        aria-label="Filter measurements"
        style={{
          margin: '0 10px 8px', padding: '6px 10px', fontSize: 12,
          background: 'var(--bg-main)', color: 'var(--text-main)',
          border: '1px solid var(--border-color)', borderRadius: 6, outline: 'none',
        }}
      />

      {/* ── Navigation list ── */}
      <div className={styles.measureList} ref={listRef} role="listbox" aria-label="Measurements">
        {/* All Measurements */}
        <div
          className={`${styles.measureItem} ${selectedSub === 'all' ? styles.active : ''}`}
          onClick={() => handleSelect('all')}
        >
          <span className={styles.dot} style={{ background: 'var(--text-muted)' }} />
          <span className={styles.measureLabel}>
            All Measurements
          </span>
          <span className={styles.measureCount}>{fieldCount('all')}</span>
        </div>

        {/* Per-measurement items */}
        {visible.map((m) => (
          <div
            key={m.id}
            className={`${styles.measureItem} ${selectedSub === m.id ? styles.active : ''}`}
            onClick={() => handleSelect(m.id)}
            onContextMenu={(e) => handleContextMenu(e, m.id)}
            role="option"
            aria-selected={selectedSub === m.id}
            title={`${m.label || m.id} \u2014 right-click to edit`}
          >
            <span className={styles.dot} style={{ background: m.color }} />
            <span className={styles.measureLabel}>
              {m.label}
              {m.objType && OBJ_BADGE[m.objType] && (
                <small style={{ marginLeft: 6, padding: '0 4px', borderRadius: 3, fontSize: 8, fontWeight: 700,
                  letterSpacing: 0.4, color: '#a78bfa', background: '#a78bfa22', border: '1px solid #a78bfa55' }}>
                  {OBJ_BADGE[m.objType]}
                </small>
              )}
              <small className={styles.measureRange}>
                {m.regStart && m.regEnd ? `${m.regStart}\u2013${m.regEnd}` : 'N/A'}
              </small>
            </span>
            <span className={styles.measureCount}>{fieldCount(m.id)}</span>
          </div>
        ))}
        {visible.length === 0 && (
          <div style={{ padding: '8px 12px', fontSize: 12, color: 'var(--text-dim)' }}>No tables match \u201c{filter}\u201d.</div>
        )}
      </div>

      {/* ── Footer ── */}
      <div className={styles.footer}>
        <div className={styles.footerLine}>
          Total: <b className={styles.footerBold}>{totalFields}</b> fields
        </div>
        <div className={styles.footerLine}>
          Bucket:{' '}
          <b
            className={`${styles.footerBold} ${styles.clickable}`}
            onClick={() => setActiveModal('config')}
          >
            {config.bucket || 'plc'}
          </b>
          &nbsp;&nbsp;Org:{' '}
          <b
            className={`${styles.footerBold} ${styles.clickable}`}
            onClick={() => setActiveModal('config')}
          >
            {config.org || 'blackbox'}
          </b>
        </div>
        <div className={styles.footerLine}>
          Tags:{' '}
          {tagList.map((tag) => (
            <span key={tag} className={styles.tagPill}>{tag}</span>
          ))}
        </div>
        <button
          className={`btn btn-primary ${styles.newBtn}`}
          onClick={() => setActiveModal('newMeasurement')}
        >
          + New Measurement
        </button>
      </div>
    </aside>
  );
}
