import { useEffect, useMemo, useRef, useState } from 'react';
import { Database, Loader2, Plug, RefreshCw } from 'lucide-react';
import { useSchema } from '../contexts/SchemaContext';
import { api } from '../utils/api';
import { buildRelationalSchema } from '../utils/relationalModel';
import { ENGINES as ENGINE_LIST } from '../utils/engines';
import Diagram from './Diagram';
import LiveDiagram from './LiveDiagram';
import Diagnostics from './Diagnostics';
import styles from './DiagramTabs.module.css';

const ENGINE_BY_TYPE = Object.fromEntries(ENGINE_LIST.map((e) => [e.type, e]));

/**
 * DiagramTabs — the Diagram perspective, for both worlds.
 *
 * The tool grew a real ER diagram for live databases (LiveDiagram) but it was
 * only reachable from Databases → Diagram, so clicking the Diagram TAB with a
 * database connected showed the PLC register model instead. That is the same
 * split the Table Editor already solved with a lane switch, so this mirrors it:
 * connected → the live ERD; otherwise → the PLC model. Either is one click away.
 */
export default function DiagramTabs() {
  const { editorLane, setEditorLane, toast, setActiveTab } = useSchema();
  // Shares the Table Editor's lane so switching in one place is not undone by
  // the other — a user thinks in "which model am I working on", not per screen.
  const effective = editorLane ?? 'db';

  const pill = (active) => `${styles.pill} ${active ? styles.pillOn : ''}`;

  return (
    <div className={styles.wrap}>
      <div className={styles.laneBar}>
        {effective === 'plc' ? (
          <>
            <span className={styles.laneLabel}>PLC model (InfluxDB)</span>
            <button type="button" className={[pill(false), 'u-margin-left-auto'].filter(Boolean).join(' ')} onClick={() => setEditorLane('db')}>
              &larr; Back to database ERD
            </button>
          </>
        ) : (
          <>
            <span className={styles.laneLabel}>Database ERD</span>
            {/* Same opt-in as the Table Editor: the PLC diagram is a different
                model, so it opens on request rather than sitting alongside. */}
            <button type="button" className={[pill(false), 'u-margin-left-auto'].filter(Boolean).join(' ')} onClick={() => setEditorLane('plc')}>
              Open PLC model (InfluxDB)
            </button>
          </>
        )}
      </div>
      <div className={styles.body}>
        {effective === 'db' ? <LiveErdPane toast={toast} setActiveTab={setActiveTab} /> : <Diagram />}
      </div>
    </div>
  );
}

/**
 * Introspects the active connection and hands the model to LiveDiagram.
 * Mirrors LiveTableEditor's loader: key-tagged state so a connection switch
 * cannot paint a stale schema, and a sequence guard against out-of-order replies.
 */
function LiveErdPane({ toast, setActiveTab }) {
  const { activeConnection } = useSchema();
  const connId = activeConnection?.id ?? null;
  const connType = activeConnection?.type || '';
  const db = activeConnection?.database || '';
  const [nonce, setNonce] = useState(0);
  const [load, setLoad] = useState(null);
  const seqRef = useRef(0);

  const loadKey = connId ? `${connId}|${db}|${nonce}` : null;

  useEffect(() => {
    if (!loadKey) return undefined;
    const seq = ++seqRef.current;
    let off = false;
    (async () => {
      let r;
      try {
        r = await api.introspectSchema(connId, db || undefined);
      } catch (err) {
        r = { success: false, error: err.message };
      }
      if (off || seq !== seqRef.current) return; // superseded by a newer load
      if (r.success) setLoad({ key: loadKey, model: buildRelationalSchema(r, { engine: connType }) });
      else setLoad({ key: loadKey, error: r.error || 'Introspection failed', diagnostics: r.diagnostics || null });
    })();
    return () => { off = true; };
  }, [loadKey, connId, db, connType]);

  const live = load?.key === loadKey ? load : null;
  const loading = !!connId && !live;

  const engineLabel = useMemo(
    () => ENGINE_BY_TYPE[connType]?.label || connType || 'database',
    [connType],
  );

  if (!connId) {
    return (
      <div className={styles.empty}>
        <Database size={44} strokeWidth={1.25} />
        <div className={styles.emptyTitle}>No connection</div>
        <p className={styles.emptyText}>
          Connect to a database to see its tables and relationships drawn automatically.
          Or switch to <strong>PLC model</strong> above to diagram the register model.
        </p>
        <button type="button" className="btn btn-primary" onClick={() => setActiveTab('database')}>
          <Plug size={14} /> Open Databases
        </button>
      </div>
    );
  }

  return (
    <div className={styles.pane}>
      <div className={styles.connBar}>
        <Database size={13} className={styles.connIcon} />
        <span className={styles.connName}>{activeConnection.name}</span>
        <span className={styles.connMeta}>
          {engineLabel}{db ? ` · ${db}` : ''}
          {live?.model ? ` · ${live.model.schemas.reduce((n, s) => n + s.tables.length + s.views.length, 0)} objects` : ''}
        </span>
        <div className={styles.spacer} />
        <button type="button" className={`btn btn-ghost ${styles.refresh}`} onClick={() => setNonce((n) => n + 1)}>
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {loading && (
        <div className={styles.empty}><Loader2 size={22} className={styles.spin} /> Reading the schema…</div>
      )}
      {!loading && live?.error && (
        <div className={styles.errWrap}>
          <Diagnostics diagnostics={live.diagnostics} message={live.error} />
        </div>
      )}
      {!loading && live?.model && (
        <LiveDiagram model={live.model} toast={toast} connectionId={connId} />
      )}
    </div>
  );
}
