import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Download, Trash2, Check, Search, X, HardDrive } from 'lucide-react';
import { api } from '../utils/api';
import styles from './DriverManagerModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * DriverManagerModal — browse and install JDBC drivers.
 *
 * JDBC connections worked before this, but only for someone who could find the
 * right jar, name its driver class, and write that vendor's URL by hand. That
 * is the gap between "connects to any database" as a claim and as something a
 * user can do. Pick a database here and the jar is fetched from Maven Central;
 * the driver class and a URL template come with it.
 */
export default function DriverManagerModal({ open, onClose, onUse, toast }) {
  const [drivers, setDrivers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(null);   // id currently downloading
  const [q, setQ] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await api.listDrivers();
      if (r.success) setDrivers(r.drivers || []);
      else setError(r.error || 'Could not read the driver list.');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (open) load(); }, [open, load]);

  const download = async (d) => {
    setBusy(d.id);
    setError('');
    try {
      const r = await api.downloadDriver(d.id);
      if (r.success) {
        toast?.(`${d.name} installed (${(r.size / 1024 / 1024).toFixed(1)} MB)`, 'success');
        await load();
      } else {
        setError(r.error || 'Download failed.');
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (d) => {
    try {
      await api.deleteDriver(d.id);
      toast?.(`${d.name} removed`, 'success');
      await load();
    } catch (e) {
      setError(e.message);
    }
  };

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return drivers;
    return drivers.filter((d) =>
      d.name.toLowerCase().includes(needle)
      || d.id.includes(needle)
      || d.coordinates.toLowerCase().includes(needle));
  }, [drivers, q]);

  const installedCount = drivers.filter((d) => d.installed).length;

  if (!open) return null;

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="JDBC drivers" data-busy={!!busy || undefined}>
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}><HardDrive size={17} /> JDBC drivers</h2>
            <p className={styles.sub}>
              {drivers.length} databases · {installedCount} installed. Jars come from Maven Central and
              are stored locally; the driver class and URL are filled in for you.
            </p>
          </div>
          <button data-dialog-close className={styles.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={styles.search}>
          <Search size={14} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search databases or Maven coordinates…"
            aria-label="Search drivers"
          />
        </div>

        {error && <div className={styles.error}>{error}</div>}
        {loading && <div className={styles.empty}>Loading…</div>}
        {!loading && !shown.length && <div className={styles.empty}>Nothing matches “{q}”.</div>}

        <div className={styles.list}>
          {shown.map((d) => (
            <div key={d.id} className={styles.row}>
              <div className={styles.rowMain}>
                <div className={styles.name}>
                  {d.name}
                  {d.installed && <span className={styles.badge}><Check size={11} /> installed</span>}
                </div>
                <div className={styles.meta}>
                  <code>{d.coordinates}</code>
                </div>
                <div className={styles.meta}>
                  <span className={styles.dim}>URL</span> <code>{d.urlTemplate}</code>
                </div>
              </div>
              <div className={styles.rowActions}>
                {d.installed ? (
                  <>
                    <button className={styles.useBtn} onClick={() => onUse?.(d)}>Use</button>
                    <button className={styles.iconBtn} title={`Remove ${d.name}`} onClick={() => remove(d)}>
                      <Trash2 size={14} />
                    </button>
                  </>
                ) : (
                  <button className={styles.getBtn} disabled={busy === d.id} onClick={() => download(d)}>
                    {busy === d.id
                      ? 'Downloading…'
                      : <><Download size={13} /> Install</>}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className={styles.foot}>
          Not listed? Any driver jar still works — set the JDBC URL, driver class and jar path by hand
          on the connection.
        </div>
      </div>
    </div>
  );
}
