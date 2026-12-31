// Spatial columns. The WKB cases matter most: that is what PostGIS actually
// returns from a plain SELECT, and getting the byte order or EWKB flags wrong
// silently draws a shape somewhere in the Pacific.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGeometry, parseWkt, geometryToSvg, isGeometry, mapFit, mapOnWorld } from '../src/utils/geometry.js';
import worldLand from '../src/utils/worldLand.js';

test('WKT: every geometry type round-trips to GeoJSON', () => {
  assert.deepEqual(parseWkt('POINT(1 2)'), { type: 'Point', coordinates: [1, 2] });
  assert.deepEqual(parseWkt('LINESTRING(0 0, 1 1, 2 0)').coordinates, [[0, 0], [1, 1], [2, 0]]);
  assert.deepEqual(
    parseWkt('POLYGON((0 0, 4 0, 4 4, 0 4, 0 0),(1 1, 2 1, 2 2, 1 1))').coordinates.map((r) => r.length),
    [5, 4], 'the hole is kept as a second ring',
  );
  assert.deepEqual(parseWkt('MULTIPOINT(1 2, 3 4)').coordinates, [[1, 2], [3, 4]]);
  assert.deepEqual(parseWkt('MULTIPOINT((1 2),(3 4))').coordinates, [[1, 2], [3, 4]], 'both legal spellings');
  assert.equal(parseWkt('MULTIPOLYGON(((0 0,1 0,1 1,0 0)),((2 2,3 2,3 3,2 2)))').coordinates.length, 2);
  assert.equal(parseWkt('GEOMETRYCOLLECTION(POINT(1 2),LINESTRING(0 0,1 1))').geometries.length, 2);
});

test('WKT: SRID prefixes and Z/M dimensions are accepted, extra ordinates dropped', () => {
  assert.deepEqual(parseGeometry('SRID=4326;POINT(30 10)'), { type: 'Point', coordinates: [30, 10] });
  assert.deepEqual(parseGeometry('POINT Z (1 2 3)').coordinates, [1, 2], 'a preview is 2D');
  assert.deepEqual(parseGeometry('LINESTRING ZM (0 0 5 6, 1 1 7 8)').coordinates, [[0, 0], [1, 1]]);
});

test('WKB hex: little-endian POINT(1 2) — the PostGIS default output', () => {
  // 01 | 01000000 | 000000000000F03F | 0000000000000040
  const hex = '0101000000000000000000F03F0000000000000040';
  assert.deepEqual(parseGeometry(hex), { type: 'Point', coordinates: [1, 2] });
});

test('WKB hex: big-endian is read with the other byte order', () => {
  // 00 | 00000001 | 3FF0000000000000 | 4000000000000000
  const hex = '00000000013FF00000000000004000000000000000';
  assert.deepEqual(parseGeometry(hex), { type: 'Point', coordinates: [1, 2] });
});

test('EWKB: the SRID flag is consumed, not read as a coordinate', () => {
  // 01 | 01000020 (Point + SRID flag, little-endian) | E6100000 (4326) | 1.0 | 2.0
  const hex = '0101000020E6100000000000000000F03F0000000000000040';
  const g = parseGeometry(hex);
  assert.deepEqual(g, { type: 'Point', coordinates: [1, 2] },
    'an unconsumed SRID shifts every coordinate by four bytes');
});

test('WKB: a LINESTRING carries its point count', () => {
  // 01 | 02000000 | 02000000 (2 points) | (0,0) | (1,1)
  const hex = '010200000002000000'
    + '00000000000000000000000000000000'
    + '000000000000F03F000000000000F03F';
  assert.deepEqual(parseGeometry(hex).coordinates, [[0, 0], [1, 1]]);
});

test('GeoJSON goes through as-is, including a Feature wrapper', () => {
  const g = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  assert.deepEqual(parseGeometry(g), g);
  assert.deepEqual(parseGeometry(JSON.stringify(g)), g);
  assert.deepEqual(parseGeometry({ type: 'Feature', properties: {}, geometry: g }), g);
});

test('anything that is not a geometry is refused, quietly', () => {
  for (const v of [null, undefined, '', 'hello', '12345', '{"a":1}', 'POINTY(1 2)', 'zzzz', 42, {}]) {
    assert.equal(parseGeometry(v), null, `${JSON.stringify(v)} must not parse`);
  }
  assert.equal(isGeometry('POINT(1 2)'), true);
  assert.equal(isGeometry('not a shape'), false);
});

test('rendering fits the shape into a box and flips Y for screen coordinates', () => {
  const out = geometryToSvg('POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))', { size: 100, padding: 10 });
  assert.equal(out.type, 'Polygon');
  assert.equal(out.width, 100);
  assert.equal(out.height, 100);
  assert.equal(out.paths.length, 1);
  assert.equal(out.paths[0].fill, true, 'a polygon is closed and filled');
  assert.match(out.paths[0].d, /Z$/);
  // (0,0) is the bottom-left of the data and must land at the BOTTOM of the box.
  assert.match(out.paths[0].d, /^M10 90 /);
  assert.ok(out.paths[0].d.includes('L90 10'), '(10,10) lands top-right');
});

test('aspect ratio is preserved — a wide shape does not get stretched square', () => {
  const out = geometryToSvg('LINESTRING(0 0, 100 0, 100 10)', { size: 100, padding: 0 });
  assert.equal(out.width, 100);
  assert.equal(out.height, 10, 'height follows the data, not the box');
  assert.equal(out.paths[0].fill, false, 'a line is not filled');
});

test('points come back as dots, not as zero-length paths', () => {
  const out = geometryToSvg('POINT(5 5)', { size: 100, padding: 10 });
  assert.equal(out.paths.length, 0);
  assert.deepEqual(out.points, [[10, 90]], 'a lone point sits at the flipped origin of its box');
  const multi = geometryToSvg('MULTIPOINT(0 0, 10 10)', { size: 100, padding: 10 });
  assert.equal(multi.points.length, 2);
});

test('a polygon with a hole draws both rings; a collection draws everything', () => {
  const holed = geometryToSvg('POLYGON((0 0,10 0,10 10,0 10,0 0),(2 2,4 2,4 4,2 2))');
  assert.equal(holed.paths.length, 2);
  const mixed = geometryToSvg('GEOMETRYCOLLECTION(POINT(0 0),LINESTRING(0 0,5 5))');
  assert.equal(mixed.points.length, 1);
  assert.equal(mixed.paths.length, 1);
});

test('an empty or unrenderable geometry returns null instead of a broken box', () => {
  assert.equal(geometryToSvg('POLYGON EMPTY'), null);
  assert.equal(geometryToSvg('nope'), null);
  assert.equal(geometryToSvg(null), null);
});

// ── the world map ────────────────────────────────────────────────────────────

const fit = (value, type) => mapFit(value, parseGeometry(value), type);
/** EWKB point with an SRID, little-endian. */
const ewkb = (srid, x, y) => {
  const b = Buffer.alloc(25);
  b.writeUInt8(1, 0); b.writeUInt32LE(0x20000001, 1); b.writeUInt32LE(srid, 5);
  b.writeDoubleLE(x, 9); b.writeDoubleLE(y, 17);
  return b.toString('hex');
};

test('mapFit: only what says it is longitude/latitude goes on the map unasked', () => {
  assert.equal(fit('SRID=4326;POINT(30 10)'), 'yes');
  assert.equal(fit(ewkb(4326, 30, 10)), 'yes');
  assert.equal(fit('POINT(30 10)', 'geometry(Point,4326)'), 'yes');
  assert.equal(fit('POINT(30 10)', 'geography'), 'yes');
  assert.equal(fit({ type: 'Point', coordinates: [30, 10] }), 'yes');
  assert.equal(fit('POINT(30 10)', 'geometry'), 'maybe');
});

test('mapFit: other coordinate systems and numbers off the globe are refused', () => {
  assert.equal(fit('SRID=3857;POINT(30 10)'), 'no');
  assert.equal(fit(ewkb(27700, 30, 10)), 'no');
  assert.equal(fit('POINT(30 10)', 'geometry(Point,3857)'), 'no');
  assert.equal(fit('{"type":"Point","coordinates":[30,10],"crs":{"type":"name","properties":{"name":"EPSG:3857"}}}'), 'no');
  assert.equal(fit('POINT(500000 4500000)', 'geography'), 'no');
  assert.equal(fit('POINT(10 95)'), 'no');
});

test('the bundled outline puts land and sea where they are', () => {
  // Even-odd over every ring, the way the map fills them.
  const onLand = (lon, lat) => worldLand.reduce((inside, r) => {
    const x = lon * 10;
    const y = lat * 10;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      if ((r[i + 1] > y) !== (r[j + 1] > y) && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
    }
    return inside;
  }, false);
  for (const [lon, lat] of [[2, 48], [-100, 40], [134, -25], [20, 5], [0, -85], [-175, 67], [170, 66]]) {
    assert.ok(onLand(lon, lat), `${lon},${lat} is land`);
  }
  for (const [lon, lat] of [[-140, 0], [-30, 0], [80, -30], [51, 42], [-175, 40]]) {
    assert.ok(!onLand(lon, lat), `${lon},${lat} is water`);
  }
});

test('mapOnWorld places a point in its window, north up', () => {
  const m = mapOnWorld(parseGeometry('POINT(0 0)'), { size: 360 });
  assert.equal(m.width, 360);
  assert.equal(m.height, 180);
  assert.deepEqual(m.points, [[180, 90]]);            // the middle of a 90 x 45 degree window
  assert.equal(m.ring, null);
  const north = mapOnWorld(parseGeometry('POINT(0 89)'), { size: 360 });
  assert.ok(north.points[0][1] < 10, 'the window stops at the pole and the point is at its top');
});
