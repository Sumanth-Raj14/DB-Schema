// ER notation markers. The notation is not decoration — a reader trained on
// IDEF1X reads a filled circle as a specific claim about the relationship — so
// each one has to emit its own distinct geometry rather than a restyled default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTATIONS, NOTATION_IDS, endpointMarker, endDirection, dashesNonIdentifying, notationHint,
} from '../src/utils/erdNotation.js';

const GEO = { x: 100, y: 100, dx: 1, dy: 0 }; // endpoint, pointing right

test('every notation is implemented and produces geometry', () => {
  for (const id of NOTATION_IDS) {
    const many = endpointMarker({ many: true, optional: false }, id, GEO);
    const total = many.paths.length + many.circles.length + many.labels.length;
    assert.ok(total > 0, `${id} produced no marker for a "many" end`);
  }
});

test("crow's foot: many is a three-prong fork, one is a bar", () => {
  const many = endpointMarker({ many: true }, 'crowsfoot', GEO);
  assert.equal(many.paths.length, 4, 'three prongs plus the mandatory bar');
  const one = endpointMarker({ many: false }, 'crowsfoot', GEO);
  assert.ok(one.paths.length < many.paths.length, 'a "one" end is simpler than a "many" end');
});

test("crow's foot: optional draws a hollow circle, mandatory does not", () => {
  const opt = endpointMarker({ many: true, optional: true }, 'crowsfoot', GEO);
  const req = endpointMarker({ many: true, optional: false }, 'crowsfoot', GEO);
  assert.equal(opt.circles.length, 1);
  assert.equal(opt.circles[0].fill, false, 'optionality is a HOLLOW circle');
  assert.equal(req.circles.length, 0);
});

test('IDEF1X: the child end is a filled circle', () => {
  const child = endpointMarker({ many: true }, 'idef1x', GEO);
  assert.equal(child.circles.length, 1);
  assert.equal(child.circles[0].fill, true, 'IDEF1X marks the child with a FILLED circle');
});

test('IDEF1X: an optional parent end is a diamond, not a circle', () => {
  const parent = endpointMarker({ many: false, optional: true }, 'idef1x', GEO);
  assert.equal(parent.circles.length, 0);
  assert.equal(parent.paths.length, 1);
  assert.ok(parent.paths[0].trim().endsWith('Z'), 'the diamond must be a closed path');
});

test('UML and Chen write text instead of drawing shapes', () => {
  const uml = endpointMarker({ many: true, optional: false }, 'uml', GEO);
  assert.equal(uml.paths.length, 0);
  assert.equal(uml.labels.length, 1);
  assert.equal(uml.labels[0].text, '1..*');

  assert.equal(endpointMarker({ many: true, optional: true }, 'uml', GEO).labels[0].text, '0..*');
  assert.equal(endpointMarker({ many: false, optional: true }, 'uml', GEO).labels[0].text, '0..1');
  assert.equal(endpointMarker({ many: false, optional: false }, 'uml', GEO).labels[0].text, '1');

  const chen = endpointMarker({ many: true }, 'chen', GEO);
  assert.equal(chen.labels[0].text, 'N');
  assert.equal(endpointMarker({ many: false }, 'chen', GEO).labels[0].text, '1');
});

test('the notations produce genuinely different output, not restyled defaults', () => {
  const spec = { many: true, optional: true };
  const shapes = NOTATION_IDS.map((id) => JSON.stringify(endpointMarker(spec, id, GEO)));
  assert.equal(new Set(shapes).size, NOTATION_IDS.length, 'two notations rendered identically');
});

test('markers follow the line direction', () => {
  const right = endpointMarker({ many: true }, 'crowsfoot', { x: 0, y: 0, dx: 1, dy: 0 });
  const down = endpointMarker({ many: true }, 'crowsfoot', { x: 0, y: 0, dx: 0, dy: 1 });
  assert.notEqual(right.paths[0], down.paths[0], 'a vertical edge must not reuse horizontal geometry');
});

test('endDirection returns a unit vector, and survives a zero-length edge', () => {
  const d = endDirection({ x: 10, y: 0 }, { x: 0, y: 0 });
  assert.ok(Math.abs(Math.hypot(d.dx, d.dy) - 1) < 1e-9);
  assert.equal(d.dx, 1);
  const degenerate = endDirection({ x: 5, y: 5 }, { x: 5, y: 5 });
  assert.ok(Number.isFinite(degenerate.dx) && Number.isFinite(degenerate.dy), 'must not be NaN');
});

test('only IDEF1X dashes non-identifying relationships', () => {
  assert.equal(dashesNonIdentifying('idef1x'), true);
  for (const id of NOTATION_IDS.filter((i) => i !== 'idef1x')) {
    assert.equal(dashesNonIdentifying(id), false);
  }
});

test('every notation carries a label and a one-line hint for the picker', () => {
  for (const n of NOTATIONS) {
    assert.ok(n.label?.trim(), `${n.id} has no label`);
    assert.ok(n.hint?.trim(), `${n.id} has no hint`);
    assert.equal(notationHint(n.id), n.hint);
  }
  assert.equal(notationHint('nonsense'), NOTATIONS[0].hint, 'an unknown id falls back to the default');
});
