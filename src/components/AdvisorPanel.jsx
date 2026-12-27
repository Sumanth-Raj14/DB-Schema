import React, { useMemo, useState } from 'react';
import { ShieldCheck, AlertTriangle, Info, Copy, CheckCircle2, Play } from 'lucide-react';
import { analyzeRelationalSchema, advisorSummary } from '../utils/schemaAdvisor';
import { applyMigration } from '../utils/applyMigration';
import styles from './AdvisorPanel.module.css';

/**
 * AdvisorPanel — local schema review (no AI). Lists design findings with
 * suggested SQL fixes, computed purely from the introspected model.
 * Props: model (RelationalSchema), toast
 */
export default function AdvisorPanel({ model, connectionId, toast }) {
  const findings = useMemo(() => analyzeRelationalSchema(model), [model]);
  const summary = advisorSummary(findings);
  const [confirmIdx, setConfirmIdx] = useState(null);

  const copy = (sql) => navigator.clipboard?.writeText(sql).then(
    () => toast?.('SQL copied', 'success'), () => toast?.('Clipboard unavailable', 'error'));

  const apply = async (i, sql) => {
    if (confirmIdx !== i) { setConfirmIdx(i); return; }
    setConfirmIdx(null);
    await applyMigration(connectionId, sql, toast);
  };
  const runnable = (sql) => sql && !sql.trim().startsWith('--');

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <ShieldCheck size={15} className={styles.headerIcon} />
        <span className={styles.headerTitle}>Schema Advisor</span>
        {summary.total > 0 && (
          <span className={styles.counts}>
            {summary.warnings > 0 && <span className={styles.warn}>{summary.warnings} warning{summary.warnings === 1 ? '' : 's'}</span>}
            {summary.infos > 0 && <span className={styles.info}>{summary.infos} note{summary.infos === 1 ? '' : 's'}</span>}
          </span>
        )}
      </div>

      {findings.length === 0 ? (
        <div className={styles.clean}>
          <CheckCircle2 size={28} className={styles.cleanIcon} />
          <div>No issues found.</div>
          <div className={styles.cleanSub}>Primary keys, foreign-key indexes and relationships look healthy.</div>
        </div>
      ) : (
        <div className={styles.list}>
          {findings.map((f, i) => (
            <div key={i} className={`${styles.card} ${f.severity === 'warning' ? styles.cardWarn : styles.cardInfo}`}>
              <div className={styles.cardHead}>
                {f.severity === 'warning' ? <AlertTriangle size={13} className={styles.warnIcon} /> : <Info size={13} className={styles.infoIcon} />}
                <span className={styles.cardTitle}>{f.title}</span>
              </div>
              <div className={styles.cardDetail}>{f.detail}</div>
              {f.sql && (
                <div className={styles.sqlRow}>
                  <code className={styles.sql}>{f.sql}</code>
                  <button className={styles.copyBtn} onClick={() => copy(f.sql)} title="Copy SQL"><Copy size={12} /></button>
                  {connectionId != null && runnable(f.sql) && (
                    <button className={`${styles.copyBtn} ${confirmIdx === i ? styles.applyConfirm : ''}`} onClick={() => apply(i, f.sql)} title="Apply to database (write mode)"><Play size={12} /></button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
