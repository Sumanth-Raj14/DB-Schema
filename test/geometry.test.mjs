// Spatial columns. The WKB cases matter most: that is what PostGIS actually
// returns from a plain SELECT, and getting the byte order or EWKB flags wrong
// silently draws a shape somewhere in the Pacific.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGeometry, parseWkt, geometryToSvg, isGeometry } from '../src/utils/geometry.js';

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
