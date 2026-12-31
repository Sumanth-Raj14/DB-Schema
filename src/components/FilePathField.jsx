import { useEffect, useState } from 'react';
import { CornerLeftUp, File, Folder } from 'lucide-react';
import { api } from '../utils/api';
import styles from './ConnectionManager.module.css';

/** The path of a database file: typed, or picked from the folders of this computer. */
export default function FilePathField({ value, onChange }) {
  const [at, setAt] = useState(null); // the folder asked for; null while the list is closed
  const [list, setList] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (at === null) return undefined;
    let live = true;
    api.browseFiles(at).then((r) => {
      if (!live) return;
      // After a refusal the last folder stays on screen, so there is a way back.
      if (r.success) setList(r);
      setError(r.success ? '' : r.code === 'NOT_LOCAL'
        ? 'Folders are listed only when the app runs on your own computer. Type the full path of the file on the server machine.'
        : r.error);
    }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [at]);

  const item = (key, Icon, name, onClick) => (
    <button key={key} type="button" className={styles.browserEntry} onClick={onClick}><Icon size={13} /> {name}</button>
  );

  return (
    <div className={styles.formField}>
      <label className={styles.formLabel} htmlFor="db-file-path">File Path</label>
      <div className={styles.browserPathRow}>
        <input id="db-file-path" className={styles.formInput} placeholder="e.g. C:/data/mydb.db" value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className={styles.browserBtn} aria-expanded={at !== null}
          onClick={() => { setError(''); setList(null); setAt(at === null ? value : null); }}>Browse…</button>
      </div>
      {at !== null && (
        <div className={styles.browser}>
          {error && <span className={styles.formHint} role="alert">{error}</span>}
          {list && (
            <>
              <span className={styles.formHint}>{list.dir}</span>
              <div className={styles.browserList} role="group" aria-label="Files on this computer">
                {list.parent && item('up', CornerLeftUp, 'Up one folder', () => setAt(list.parent))}
                {!list.parent && list.drives.map((d) => item(d, Folder, d, () => setAt(d)))}
                {list.entries.map((f) => item(f.path, f.folder ? Folder : File, f.name,
                  () => { if (f.folder) setAt(f.path); else { onChange(f.path); setAt(null); } }))}
              </div>
              {list.more && <span className={styles.formHint}>Only the first 1000 entries are shown. Type the path of any other file.</span>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
