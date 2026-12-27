import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromJSONSchema } from '../src/utils/formats/fromJSONSchema.js';

test('fromJSONSchema: $defs table maps types + required -> nn', () => {
  const doc = JSON.stringify({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $defs: {
      readings: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          name: { type: 'string' },
          score: { type: 'number' },
        },
        required: ['id'],
      },
    },
  });

  const { measurements, rows } = fromJSONSchema(doc);
  assert.equal(measurements.length, 1);
  assert.equal(measurements[0].id, 'readings');

  const id = rows.find((r) => r.key === 'id');
  assert.equal(id.dtype, 'i32');
  assert.equal(id.nn, true);

  const score = rows.find((r) => r.key === 'score');
  assert.equal(score.itype, 'float');

  const name = rows.find((r) => r.key === 'name');
  assert.equal(name.nn, false);
});

test('fromJSONSchema: mixed-case table keeps rows.sub === measurements.id', () => {
  // OpenAPI-style, mixed-case model name. Rows must stay linked to their table.
  const doc = JSON.stringify({
    components: {
      schemas: {
        UserAccount: {
          type: 'object',
          properties: { id: { type: 'integer' }, email: { type: 'string' } },
          required: ['id'],
        },
      },
    },
  });
  const { measurements, rows } = fromJSONSchema(doc);
  assert.equal(measurements.length, 1);
  const id = measurements[0].id;
  assert.ok(rows.length > 0);
  for (const r of rows) assert.equal(r.sub, id); // no orphaned columns
});

test('fromJSONSchema: nullable union picks the non-null type', () => {
  const doc = JSON.stringify({
    $defs: { t: { type: 'object', properties: { n: { type: ['number', 'null'] } } } },
  });
  const { rows } = fromJSONSchema(doc);
  assert.equal(rows.find((r) => r.key === 'n').itype, 'float');
});

test('fromJSONSchema: invalid JSON returns an empty model (no throw)', () => {
  assert.deepEqual(fromJSONSchema('{ not json'), { measurements: [], rows: [] });
});

test('fromJSONSchema: empty/non-table inputs do not throw', () => {
  assert.deepEqual(fromJSONSchema(''), { measurements: [], rows: [] });
  assert.deepEqual(fromJSONSchema(null), { measurements: [], rows: [] });
  assert.deepEqual(fromJSONSchema('123'), { measurements: [], rows: [] });
  assert.deepEqual(fromJSONSchema('[]'), { measurements: [], rows: [] });
  // schema with no properties is skipped, not crashed on
  assert.deepEqual(fromJSONSchema('{"$defs":{"x":{"type":"string"}}}'), { measurements: [], rows: [] });
});
