/**
 * geometry.js — read a spatial column and turn it into something you can look at.
 *
 * A geometry cell arrives in one of three shapes depending on the driver:
 *   • WKB hex   — what PostGIS hands back from a plain SELECT ("0101000000…"),
 *                 optionally EWKB with an SRID
 *   • WKT/EWKT  — "POINT(1 2)", "SRID=4326;POINT(1 2)"
 *   • GeoJSON   — from ST_AsGeoJSON, or a JSON column
 *
 * All three normalise to a GeoJSON geometry, which is then flattened into SVG
 * path data. Pure: no DOM, no innerHTML — the viewer composes real SVG elements
 * from the path strings, so nothing here can inject markup.
 */

import worldLand from './worldLand.js';

const GEOM_TYPES = {
  1: 'Point', 2: 'LineString', 3: 'Polygon',
  4: 'MultiPoint', 5: 'MultiLineString', 6: 'MultiPolygon', 7: 'GeometryCollection',
};

// ── WKB ──────────────────────────────────────────────────────────────────────

/** Hex string → bytes, or null when it isn't clean hex. */
function hexToBytes(hex) {
  const s = String(hex).trim().replace(/^\\x/i, '');
  if (s.length < 18 || s.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(s)) return null;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}

/** Cursor over a WKB buffer; each geometry re-reads the byte order, as the spec allows. */
function reader(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  let little = true;
  return {
    order() { little = view.getUint8(pos) === 1; pos += 1; },
    u32() { const v = view.getUint32(pos, little); pos += 4; return v; },
    f64() { const v = view.getFloat64(pos, little); pos += 8; return v; },
    get done() { return pos >= bytes.length; },
  };
}

function readWkbGeometry(r) {
  r.order();
  const raw = r.u32();
  // EWKB packs flags into the high bits: Z (0x80000000), M (0x40000000), SRID (0x20000000).
  const hasZ = !!(raw & 0x80000000);
  const hasM = !!(raw & 0x40000000);
  const hasSrid = !!(raw & 0x20000000);
  let code = raw & 0x0fffffff;
  // ISO WKB encodes dimensions in the type number instead: 1000 = Z, 2000 = M, 3000 = ZM.
  const isoZ = code >= 1000 && code < 2000;
  const isoM = code >= 2000 && code < 3000;
  const isoZM = code >= 3000 && code < 4000;
  if (code >= 1000) code %= 1000;
  const type = GEOM_TYPES[code];
  if (!type) throw new Error(`Unknown WKB geometry type ${code}`);
  if (hasSrid) r.u32();

  const dims = 2 + (hasZ || isoZ || isoZM ? 1 : 0) + (hasM || isoM || isoZM ? 1 : 0);
  const point = () => {
    const p = [r.f64(), r.f64()];
    for (let i = 2; i < dims; i++) r.f64();   // Z/M are read and dropped: this draws a map
    return p;
  };
  const ring = () => { const n = r.u32(); const out = []; for (let i = 0; i < n; i++) out.push(point()); return out; };
  const list = (fn) => { const n = r.u32(); const out = []; for (let i = 0; i < n; i++) out.push(fn()); return out; };

  if (type === 'Point') return { type, coordinates: point() };
  if (type === 'LineString') return { type, coordinates: ring() };
  if (type === 'Polygon') return { type, coordinates: list(ring) };
  // Multi* and collections nest complete WKB geometries, each with its own byte order.
  if (type === 'MultiPoint') return { type, coordinates: list(() => readWkbGeometry(r).coordinates) };
  if (type === 'MultiLineString') return { type, coordinates: list(() => readWkbGeometry(r).coordinates) };
  if (type === 'MultiPolygon') return { type, coordinates: list(() => readWkbGeometry(r).coordinates) };
  return { type: 'GeometryCollection', geometries: list(() => readWkbGeometry(r)) };
}

// ── WKT ──────────────────────────────────────────────────────────────────────

const WKT_HEAD = /^\s*(?:SRID\s*=\s*\d+\s*;\s*)?([A-Z]+)\s*(?:Z|M|ZM)?\s*(\(|EMPTY)/i;

/** Split a comma-separated list at depth 0 of nested parentheses. */
function splitTop(s) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ',' && depth === 0) { parts.push(s.slice(start, i)); start = i + 1; }
  }
  parts.push(s.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

const strip = (s) => {
  const t = s.trim();
  return t.startsWith('(') && t.endsWith(')') ? t.slice(1, -1) : t;
};
const parsePoint = (s) => {
  const nums = s.trim().split(/\s+/).map(Number);
  if (nums.length < 2 || nums.some((n) => !Number.isFinite(n))) throw new Error('Bad coordinate');
  return [nums[0], nums[1]];              // Z/M dropped
};
const parsePoints = (s) => splitTop(strip(s)).map(parsePoint);
const parseRings = (s) => splitTop(strip(s)).map(parsePoints);

export function parseWkt(text) {
  const m = WKT_HEAD.exec(text);
  if (!m) return null;
  const type = m[1].toUpperCase();
  if (m[2].toUpperCase() === 'EMPTY') return { type: GEOM_TYPES[Object.keys(GEOM_TYPES).find((k) => GEOM_TYPES[k].toUpperCase() === type)] || 'Point', coordinates: [] };
  const body = text.slice(text.indexOf('(', m.index));

  if (type === 'POINT') return { type: 'Point', coordinates: parsePoint(strip(body)) };
  if (type === 'LINESTRING') return { type: 'LineString', coordinates: parsePoints(body) };
  if (type === 'MULTIPOINT') {
    // Both "MULTIPOINT(1 2, 3 4)" and "MULTIPOINT((1 2),(3 4))" are legal.
    return { type: 'MultiPoint', coordinates: splitTop(strip(body)).map((p) => parsePoint(strip(p))) };
  }
  if (type === 'POLYGON') return { type: 'Polygon', coordinates: parseRings(body) };
  if (type === 'MULTILINESTRING') return { type: 'MultiLineString', coordinates: parseRings(body) };
  if (type === 'MULTIPOLYGON') return { type: 'MultiPolygon', coordinates: splitTop(strip(body)).map(parseRings) };
  if (type === 'GEOMETRYCOLLECTION') {
    return { type: 'GeometryCollection', geometries: splitTop(strip(body)).map(parseWkt).filter(Boolean) };
  }
  return null;
}

// ── Entry point ──────────────────────────────────────────────────────────────

const VALID = new Set(Object.values(GEOM_TYPES));

/** Normalise any supported spatial encoding to a GeoJSON geometry, or null. */
export function parseGeometry(value) {
  if (value == null) return null;

  if (typeof value === 'object') {
    // A GeoJSON Feature wraps the geometry we actually want to draw.
    const g = value.type === 'Feature' ? value.geometry : value;
    return g && VALID.has(g.type) ? g : null;
  }

  const s = String(value).trim();
  if (!s) return null;

  if (s[0] === '{') {
    try { return parseGeometry(JSON.parse(s)); } catch { return null; }
  }
  if (/^[A-Z]/i.test(s) && WKT_HEAD.test(s)) {
    try { return parseWkt(s); } catch { return null; }
  }
  const bytes = hexToBytes(s);
  if (bytes) {
    try {
      const g = readWkbGeometry(reader(bytes));
      return VALID.has(g.type) ? g : null;
    } catch { return null; }
  }
  return null;
}

export const isGeometry = (value) => parseGeometry(value) != null;

// ── Rendering ────────────────────────────────────────────────────────────────

/** Every coordinate in a geometry, flat. */
function allPoints(g, out = []) {
  if (!g) return out;
  if (g.type === 'GeometryCollection') { (g.geometries || []).forEach((x) => allPoints(x, out)); return out; }
  const walk = (c) => {
    if (typeof c[0] === 'number') out.push(c);
    else c.forEach(walk);
  };
  if (Array.isArray(g.coordinates) && g.coordinates.length) walk(g.coordinates);
  return out;
}

const fmt = (n) => (Math.round(n * 100) / 100);

/**
 * Flatten a geometry into SVG path data in a fitted, y-flipped viewBox.
 *
 * Y is flipped because SVG grows downward while latitude grows upward — without
 * it every map prints upside down. Points come back separately so the caller can
 * draw them as visible dots rather than zero-length paths.
 *
 * @returns {{ width, height, paths: {d:string, fill:boolean}[], points: [number,number][], bounds, count }|null}
 */
export function geometryToSvg(geometry, { size = 240, padding = 8, view = null } = {}) {
  const g = typeof geometry === 'object' && geometry?.type ? geometry : parseGeometry(geometry);
  if (!g) return null;
  const pts = allPoints(g);
  if (!pts.length) return null;

  // `view` fixes the window instead of fitting it, so two shapes share one projection.
  const xs = view ? [view.minX, view.maxX] : pts.map((p) => p[0]);
  const ys = view ? [view.minY, view.maxY] : pts.map((p) => p[1]);
  const minX = Math.min(...xs); const maxX = Math.max(...xs);
  const minY = Math.min(...ys); const maxY = Math.max(...ys);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  // One scale for both axes: a stretched map is a lie about the shape.
  const scale = (size - padding * 2) / Math.max(spanX, spanY);
  const width = spanX * scale + padding * 2;
  const height = spanY * scale + padding * 2;
  const X = (x) => fmt(padding + (x - minX) * scale);
  const Y = (y) => fmt(height - padding - (y - minY) * scale);

  const paths = [];
  const points = [];
  const line = (coords, close) => {
    if (!coords.length) return;
    const d = coords.map((c, i) => `${i ? 'L' : 'M'}${X(c[0])} ${Y(c[1])}`).join(' ') + (close ? ' Z' : '');
    paths.push({ d, fill: !!close });
  };
  const add = (geom) => {
    if (!geom) return;
    switch (geom.type) {
      case 'Point': points.push([X(geom.coordinates[0]), Y(geom.coordinates[1])]); break;
      case 'MultiPoint': geom.coordinates.forEach((c) => points.push([X(c[0]), Y(c[1])])); break;
      case 'LineString': line(geom.coordinates, false); break;
      case 'MultiLineString': geom.coordinates.forEach((l) => line(l, false)); break;
      case 'Polygon': geom.coordinates.forEach((r) => line(r, true)); break;
      case 'MultiPolygon': geom.coordinates.forEach((poly) => poly.forEach((r) => line(r, true))); break;
      case 'GeometryCollection': (geom.geometries || []).forEach(add); break;
      default: break;
    }
  };
  add(g);

  return {
    width: fmt(width),
    height: fmt(height),
    paths,
    points,
    bounds: { minX, minY, maxX, maxY },
    count: pts.length,
    type: g.type,
  };
}

// ── World map ────────────────────────────────────────────────────────────────

// Coordinate systems whose numbers are degrees of longitude and latitude. The
// datums differ by metres at most, which a 1:110m outline cannot show.
const LON_LAT_SRIDS = new Set([4326, 4269, 4267, 4258, 4283, 4617, 4674, 4490, 4167]);

/** The coordinate system a value names itself (EWKT, EWKB, old GeoJSON), or 0. */
function valueSrid(value) {
  if (typeof value === 'string') {
    const s = value.trim();
    const ewkt = /^SRID\s*=\s*(\d+)\s*;/i.exec(s);
    if (ewkt) return Number(ewkt[1]);
    if (s[0] === '{') { try { return valueSrid(JSON.parse(s)); } catch { return 0; } }
    const bytes = hexToBytes(s);
    if (!bytes) return 0;
    const head = new DataView(bytes.buffer);
    const little = head.getUint8(0) === 1;
    return head.getUint32(1, little) & 0x20000000 ? head.getUint32(5, little) : 0;
  }
  const name = String(value?.crs?.properties?.name || value?.geometry?.crs?.properties?.name || '');
  if (!name) return 0;
  if (/CRS84$/i.test(name)) return 4326;
  return Number(/(\d+)$/.exec(name)?.[1] ?? -1);   // a named system we cannot read is not assumed
}

/**
 * Whether a shape may be drawn on the world map.
 *   'yes'   the data says its coordinates are longitude and latitude
 *   'maybe' nothing says, and the numbers fit the globe: only the user knows
 *   'no'    another coordinate system, or numbers that are not on the globe
 */
export function mapFit(value, geometry, columnType) {
  const pts = allPoints(geometry);
  if (!pts.length || !pts.every(([x, y]) => Math.abs(x) <= 180 && Math.abs(y) <= 90)) return 'no';
  const type = String(columnType || '');
  const declared = /^\s*geo(?:metry|graphy)\s*\(\s*\w+\s*,\s*(\d+)\s*\)/i.exec(type);
  const srid = valueSrid(value) || Number(declared?.[1] ?? 0);
  if (srid) return LON_LAT_SRIDS.has(srid) ? 'yes' : 'no';
  // GeoJSON is longitude and latitude by definition (RFC 7946), and so is a geography column.
  const geoJson = typeof value === 'object' || String(value).trim().startsWith('{');
  return geoJson || /geography/i.test(type) ? 'yes' : 'maybe';
}

const LAND = {
  type: 'MultiPolygon',
  coordinates: worldLand.map((ring) => [
    Array.from({ length: ring.length / 2 }, (_, i) => [ring[2 * i] / 10, ring[2 * i + 1] / 10]),
  ]),
};

/**
 * A shape on the world outline, flat longitude/latitude projection: a 2:1 window
 * on the globe around it, the land there, and the shape on top. Call it only for
 * a shape mapFit() did not refuse.
 * ponytail: a shape that crosses the date line is drawn the long way round.
 */
export function mapOnWorld(geometry, { size = 420 } = {}) {
  const fitted = geometryToSvg(geometry);
  if (!fitted) return null;
  const { minX, maxX, minY, maxY } = fitted.bounds;
  // At least 90 degrees wide, so there is always some coast to place it by.
  const w = Math.min(360, Math.max(90, (maxX - minX) * 1.4, (maxY - minY) * 2.8));
  const h = w / 2;
  const start = (mid, span, edge) => Math.min(edge - span, Math.max(-edge, mid - span / 2));
  const x = start((minX + maxX) / 2, w, 180);
  const y = start((minY + maxY) / 2, h, 90);
  const opts = { size, padding: 0, view: { minX: x, minY: y, maxX: x + w, maxY: y + h } };
  const shape = geometryToSvg(geometry, opts);
  const scale = size / w;
  // A line or area too small to see at this scale gets a ring around it.
  const tiny = shape.paths.length > 0 && Math.max(maxX - minX, maxY - minY) * scale < 6;
  return {
    ...shape,
    land: geometryToSvg(LAND, opts).paths,
    ring: tiny ? [((minX + maxX) / 2 - x) * scale, shape.height - ((minY + maxY) / 2 - y) * scale] : null,
  };
}
