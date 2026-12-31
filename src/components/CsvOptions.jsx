import { useId, useState } from 'react';
import { loadCsvOptions, saveCsvOptions } from '../utils/csvOptions';
import styles from './CsvOptions.module.css';

/** Separator, quoting and NULL text for every CSV export. `floating` opens it over the page. */
export default function CsvOptions({ floating = false }) {
  const [o, setO] = useState(loadCsvOptions);
  const listId = useId();
  const set = (patch) => {
    const next = { ...o, ...patch };
    // The NULL text cannot hold the separator or the quote, or the file would not read back.
    next.nullLiteral = next.nullLiteral.split(next.delimiter).join('').split(next.quote).join('');
    setO(next);
    saveCsvOptions(next);
  };

  return (
    <details className={floating ? styles.floating : styles.inline}>
      <summary className={styles.summary}>CSV options</summary>
      <div className={styles.panel}>
        <label className={styles.row}>
          <span>Separator</span>
          <select aria-label="Separator" value={o.delimiter} onChange={(e) => set({ delimiter: e.target.value })}>
            <option value=",">Comma</option>
            <option value=";">Semicolon</option>
            <option value={'\t'}>Tab</option>
            <option value="|">Pipe</option>
          </select>
        </label>
        <label className={styles.row}>
          <span>Quote character</span>
          <select aria-label="Quote character" value={o.quote} onChange={(e) => set({ quote: e.target.value })}>
            <option value={'"'}>Double quote</option>
            <option value="'">Single quote</option>
          </select>
        </label>
        <label className={styles.row}>
          <span>Quote values</span>
          <select aria-label="Quote values" value={o.alwaysQuote ? 'all' : 'needed'} onChange={(e) => set({ alwaysQuote: e.target.value === 'all' })}>
            <option value="needed">Only when needed</option>
            <option value="all">Every value</option>
          </select>
        </label>
        <label className={styles.row}>
          <span>Empty value (NULL)</span>
          <input
            aria-label="Empty value (NULL)" value={o.nullLiteral} list={listId} maxLength={20} placeholder="(nothing)"
            onChange={(e) => set({ nullLiteral: e.target.value })}
          />
          <datalist id={listId}>
            <option value="NULL" />
            <option value={'\\N'} />
          </datalist>
        </label>
      </div>
    </details>
  );
}
