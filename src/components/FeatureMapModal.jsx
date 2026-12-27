import { useEffect, useMemo, useState } from 'react';
import { X, Search, Compass, ArrowRight } from 'lucide-react';
import { FEATURE_GROUPS, FEATURE_COUNT, searchFeatures } from '../utils/featureCatalog';
import { useSchema } from '../contexts/SchemaContext';
import styles from './FeatureMapModal.module.css';

/**
 * FeatureMapModal — the whole workbench in one searchable list.
 *
 * Every capability with the exact path to reach it. This exists because a
 * feature nobody can find is a feature that does not exist: the tool had grown
 * past the point where its own toolbars could advertise what it does.
 */
export default function FeatureMapModal({ onClose }) {
  const { setActiveTab } = useSchema();
  const [query, setQuery] = useState('');
  const groups = useMemo(() => searchFeatures(query), [query]);
  const shownCount = groups.reduce((n, g) => n + g.items.length, 0);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const go = (tab) => { if (tab) { setActiveTab(tab); onClose(); } };

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} role="dialog" aria-label="Feature map">
        <div className={styles.header}>
          <Compass size={15} className={styles.icon} />
          <span className={styles.title}>Feature map</span>
          <span className={styles.sub}>
            {query ? `${shownCount} of ${FEATURE_COUNT}` : `${FEATURE_COUNT} capabilities`}
          </span>
          <div className={styles.spacer} />
          <div className={styles.searchRow}>
            <Search size={13} className={styles.searchIcon} />
            <input
              className={styles.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search — barcode, parquet, proxy, form…"
              aria-label="Search features"
              autoFocus
            />
          </div>
          <button className={styles.iconBtn} onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>

        <div className={styles.body}>
          {groups.length === 0 && (
            <div className={styles.empty}>Nothing matches “{query}”.</div>
          )}
          {groups.map((g) => (
            <section key={g.id} className={styles.group}>
              <div className={styles.groupHead}>
                <h3 className={styles.groupTitle}>{g.title}</h3>
                <span className={styles.groupCount}>{g.items.length}</span>
              </div>
              <p className={styles.groupBlurb}>{g.blurb}</p>
              <div className={styles.items}>
                {g.items.map((it) => (
                  <div key={it.name} className={styles.item}>
                    <div className={styles.itemMain}>
                      <span className={styles.itemName}>{it.name}</span>
                      <span className={styles.itemPath}>{it.path}</span>
                      {it.note && <span className={styles.itemNote}>{it.note}</span>}
                    </div>
                    {it.tab && (
                      <button
                        type="button"
                        className={styles.goBtn}
                        onClick={() => go(it.tab)}
                        title="Open the tab that holds this"
                      >
                        Open <ArrowRight size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
