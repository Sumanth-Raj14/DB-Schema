import { useMemo, useState } from 'react';
import { BarChart3, LineChart, AreaChart, PieChart, Info } from 'lucide-react';
import styles from './ResultChart.module.css';

// Category cap for readability; larger sets are truncated with an inline note.
const CAP = 50;

// Cartesian viewBox + plot margins (SVG user units, scaled responsively).
const VW = 760;
const VH = 340;
const M = { top: 16, right: 18, bottom: 46, left: 58 };

const TYPES = [
  { id: 'bar', label: 'Bar', Icon: BarChart3 },
  { id: 'line', label: 'Line', Icon: LineChart },
  { id: 'area', label: 'Area', Icon: AreaChart },
  { id: 'pie', label: 'Pie', Icon: PieChart },
];

// ── Value helpers ────────────────────────────────────────────────────────────
/** Coerce a cell to a finite number, or null. Strips thousands separators. */
function toNum(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[, ]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** A column is numeric if ≥80% of its (sampled) non-null values parse as numbers. */
function isNumericField(rows, field) {
  let nonNull = 0;
  let num = 0;
  for (const r of rows) {
    const v = r?.[field];
    if (v == null || v === '') continue;
    nonNull += 1;
    if (toNum(v) != null) num += 1;
    if (nonNull >= 50) break;
  }
  return nonNull > 0 && num / nonNull >= 0.8;
}

function labelOf(v) {
  if (v == null || v === '') return '(null)';
  return String(v);
}

/** Compact number for axis/legend labels: 1.2k, 3.4M, 5B. */
function fmtNum(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1e12) return sign + trim(a / 1e12) + 'T';
  if (a >= 1e9) return sign + trim(a / 1e9) + 'B';
  if (a >= 1e6) return sign + trim(a / 1e6) + 'M';
  if (a >= 1e3) return sign + trim(a / 1e3) + 'k';
  return sign + trim(a);
}
function trim(x) {
  const r = Math.round(x * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function short(s, max = 10) {
  const str = String(s);
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

function ticksFor(dMin, dMax, count) {
  const arr = [];
  for (let i = 0; i <= count; i += 1) arr.push(dMin + ((dMax - dMin) * i) / count);
  return arr;
}

function pt(cx, cy, r, ang) {
  return [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];
}

// Single-accent ramp: brightest slice is full accent, rest fade toward the raised
// surface. Keeps the one-accent contract instead of a brand rainbow.
function sliceColor(i, n) {
  const pct = n <= 1 ? 90 : Math.round(90 - (i / (n - 1)) * 66);
  return `color-mix(in srgb, var(--accent-primary) ${pct}%, var(--bg-raised))`;
}

// ── Renderers (plain functions returning SVG/JSX, not components) ─────────────
function emptyState(msg, sub) {
  return (
    <div className={styles.center}>
      <BarChart3 size={26} className={styles.muted} />
      <div>{msg}</div>
      {sub && <div className={styles.centerSub}>{sub}</div>}
    </div>
  );
}

function renderCartesian(data, type) {
  const n = data.length;
  const vals = data.map((d) => d.value);
  let dMax = Math.max(0, ...vals);
  const dMin = Math.min(0, ...vals);
  if (dMin === dMax) dMax = dMin + 1;

  const pL = M.left;
  const pR = VW - M.right;
  const pT = M.top;
  const pB = VH - M.bottom;
  const pW = pR - pL;
  const pH = pB - pT;

  const yOf = (v) => pT + ((dMax - v) / (dMax - dMin)) * pH;
  const zeroY = yOf(0);
  const yticks = ticksFor(dMin, dMax, 4);
  const step = Math.max(1, Math.ceil(n / 14));
  const xCenter = (i) => {
    if (type === 'bar') return pL + (pW / n) * (i + 0.5);
    return n === 1 ? pL + pW / 2 : pL + (pW * i) / (n - 1);
  };

  let marks;
  if (type === 'bar') {
    const bw = Math.min((pW / n) * 0.68, 48);
    marks = data.map((d, i) => {
      const cx = xCenter(i);
      const top = d.value >= 0 ? yOf(d.value) : zeroY;
      const h = Math.abs(yOf(d.value) - zeroY);
      return (
        <rect key={i} className={styles.bar} x={cx - bw / 2} y={top} width={bw} height={Math.max(h, 0.5)} rx={2}>
          <title>{`${d.label}: ${d.value.toLocaleString()}`}</title>
        </rect>
      );
    });
  } else {
    const pts = data.map((d, i) => `${xCenter(i)},${yOf(d.value)}`).join(' ');
    const first = xCenter(0);
    const last = xCenter(n - 1);
    const areaD = `M ${first},${zeroY} L ${data
      .map((d, i) => `${xCenter(i)},${yOf(d.value)}`)
      .join(' L ')} L ${last},${zeroY} Z`;
    marks = (
      <>
        {type === 'area' && <path className={styles.area} d={areaD} />}
        <polyline className={styles.line} points={pts} />
        {data.map((d, i) => (
          <circle key={i} className={styles.dot} cx={xCenter(i)} cy={yOf(d.value)} r={3}>
            <title>{`${d.label}: ${d.value.toLocaleString()}`}</title>
          </circle>
        ))}
      </>
    );
  }

  return (
    <svg
      className={styles.svg}
      viewBox={`0 0 ${VW} ${VH}`}
      role="img"
      aria-label={`${type} chart`}
      preserveAspectRatio="xMidYMid meet"
    >
      {yticks.map((t, i) => (
        <line key={`g${i}`} className={styles.grid} x1={pL} y1={yOf(t)} x2={pR} y2={yOf(t)} />
      ))}
      {marks}
      <line className={styles.axis} x1={pL} y1={zeroY} x2={pR} y2={zeroY} />
      <line className={styles.axis} x1={pL} y1={pT} x2={pL} y2={pB} />
      {yticks.map((t, i) => (
        <text key={`yt${i}`} className={styles.tick} x={pL - 8} y={yOf(t) + 3} textAnchor="end">
          {fmtNum(t)}
        </text>
      ))}
      {data.map((d, i) => {
        if (i % step !== 0) return null;
        const x = xCenter(i);
        const y = pB + 14;
        return (
          <text key={`x${i}`} className={styles.tick} x={x} y={y} textAnchor="end" transform={`rotate(-32 ${x} ${y})`}>
            {short(d.label)}
          </text>
        );
      })}
    </svg>
  );
}

function renderPie(data) {
  const slices = data
    .map((d) => ({ label: d.label, value: Math.max(0, d.value) }))
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value);
  const total = slices.reduce((s, x) => s + x.value, 0);
  if (total <= 0) return null;

  const cx = 150;
  const cy = 150;
  const r = 132;
  let a0 = -Math.PI / 2;
  const paths = slices.map((s, i) => {
    const frac = s.value / total;
    const a1 = a0 + frac * Math.PI * 2;
    const [x0, y0] = pt(cx, cy, r, a0);
    const [x1, y1] = pt(cx, cy, r, a1);
    const large = frac > 0.5 ? 1 : 0;
    const d = `M ${cx},${cy} L ${x0},${y0} A ${r},${r} 0 ${large} 1 ${x1},${y1} Z`;
    a0 = a1;
    return { d, title: `${s.label}: ${s.value.toLocaleString()} (${(frac * 100).toFixed(frac < 0.1 ? 1 : 0)}%)`, key: i };
  });
  const single = slices.length === 1;

  return (
    <div className={styles.pieWrap}>
      <svg
        className={styles.pieSvg}
        viewBox="0 0 300 300"
        role="img"
        aria-label="pie chart"
        preserveAspectRatio="xMidYMid meet"
      >
        {single ? (
          <circle cx={cx} cy={cy} r={r} style={{ fill: sliceColor(0, 1) }}>
            <title>{paths[0].title}</title>
          </circle>
        ) : (
          paths.map((p) => (
            <path key={p.key} className={styles.slice} d={p.d} style={{ fill: sliceColor(p.key, slices.length) }}>
              <title>{p.title}</title>
            </path>
          ))
        )}
      </svg>
      <ul className={styles.legend}>
        {slices.map((s, i) => {
          const frac = s.value / total;
          return (
            <li key={i} className={styles.legendItem}>
              <span className={styles.swatch} style={{ background: sliceColor(i, slices.length) }} />
              <span className={styles.legendLabel} title={s.label}>{short(s.label, 18)}</span>
              <span className={styles.legendVal}>
                {fmtNum(s.value)} · {(frac * 100).toFixed(frac < 0.1 ? 1 : 0)}%
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * ResultChart — dependency-free visualization of a query/table result.
 *
 * Props:
 *   rows   {object[]}  Result rows (plain objects keyed by column name).
 *   fields {string[]}  Column names.
 *
 * Renders a control bar (chart type + X/Y column pickers) and a pure inline-SVG
 * chart. Duplicate X categories are summed for Bar and Pie. Handles no rows,
 * no numeric column, and all-null Y with a friendly message instead of crashing.
 */
export default function ResultChart({ rows = [], fields = [] }) {
  const cols = useMemo(() => (Array.isArray(fields) ? fields : []), [fields]);
  const data = useMemo(() => (Array.isArray(rows) ? rows : []), [rows]);

  const numericFields = useMemo(() => cols.filter((f) => isNumericField(data, f)), [data, cols]);
  const defaultX = useMemo(() => cols.find((f) => !numericFields.includes(f)) || cols[0] || '', [cols, numericFields]);
  const defaultY = numericFields[0] || '';

  const [type, setType] = useState('bar');
  const [xSel, setXSel] = useState('');
  const [ySel, setYSel] = useState('');

  // Effective selection derives from state with a valid fallback, so a prop
  // change that removes a column can't strand a stale selection (no effect needed).
  const xField = xSel && cols.includes(xSel) ? xSel : defaultX;
  const yField = ySel && numericFields.includes(ySel) ? ySel : defaultY;

  const prep = useMemo(() => {
    if (!xField || !yField) return { raw: [], agg: [], overRaw: false, overAgg: false };
    const pts = [];
    for (const r of data) {
      const v = toNum(r?.[yField]);
      if (v == null) continue;
      pts.push({ label: labelOf(r?.[xField]), value: v });
    }
    const m = new Map();
    for (const p of pts) m.set(p.label, (m.get(p.label) || 0) + p.value);
    const aggAll = [...m.entries()].map(([label, value]) => ({ label, value }));
    return {
      raw: pts.slice(0, CAP),
      agg: aggAll.slice(0, CAP),
      overRaw: pts.length > CAP,
      overAgg: aggAll.length > CAP,
    };
  }, [data, xField, yField]);

  const aggregated = type === 'bar' || type === 'pie';
  const truncated = aggregated ? prep.overAgg : prep.overRaw;
  const shownCount = aggregated ? prep.agg.length : prep.raw.length;

  let body;
  if (data.length === 0) {
    body = emptyState('No data to visualize.', 'Run a query or open a table to see a chart.');
  } else if (numericFields.length === 0) {
    body = emptyState('No numeric column to chart.', 'This result set has no column with numeric values.');
  } else if (prep.raw.length === 0) {
    body = emptyState('Nothing to plot.', 'The selected value column has no numeric values.');
  } else if (type === 'pie') {
    body = renderPie(prep.agg) || emptyState('Nothing to plot.', 'Pie needs positive values in the selected column.');
  } else {
    body = renderCartesian(type === 'bar' ? prep.agg : prep.raw, type);
  }

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <BarChart3 size={15} className={styles.icon} />
        <span className={styles.title}>Visualize</span>
        {yField && <span className={styles.sub}>{yField} by {xField}</span>}
      </div>

      <div className={styles.controls}>
        <div className={styles.group}>
          <span className={styles.groupLabel}>Chart</span>
          <div className={styles.segmented} role="group" aria-label="Chart type">
            {TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`btn ${type === t.id ? 'btn-primary' : ''} ${styles.seg}`}
                onClick={() => setType(t.id)}
                aria-pressed={type === t.id}
                title={t.label}
              >
                <t.Icon size={13} /> {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.group}>
          <span className={styles.groupLabel}>{type === 'pie' ? 'Category' : 'X axis'}</span>
          <select className={`select ${styles.select}`} value={xField} onChange={(e) => setXSel(e.target.value)}>
            {cols.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
        </div>

        <div className={styles.group}>
          <span className={styles.groupLabel}>{type === 'pie' ? 'Value' : 'Y axis'}</span>
          <select
            className={`select ${styles.select}`}
            value={yField}
            onChange={(e) => setYSel(e.target.value)}
            disabled={numericFields.length === 0}
          >
            {numericFields.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
        </div>

        <div className={styles.spacer} />
        {truncated && (
          <span className={styles.note}>
            <Info size={12} /> Showing first {shownCount} categories
          </span>
        )}
      </div>

      <div className={styles.body}>{body}</div>
    </div>
  );
}
