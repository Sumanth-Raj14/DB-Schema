// The print log sits next to the print button, so the property that matters
// most is that it can never stop a print: bad storage, corrupt data and junk
// options all have to be absorbed. The cap is the other one — without it the
// log would eventually eat the localStorage quota every other feature shares.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrintLog, PRINT_LOG_KEY, PRINT_LOG_MAX } from '../src/utils/printLog.js';

function memStorage() {
  const m = new Map();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

test('records the printer, options, time and report, newest first', () => {
  const s = memStorage();
  const log = createPrintLog(s);
  assert.equal(log.record({ printer: 'HP LaserJet', options: { pageSize: 'A4', rows: 3 }, at: '2026-10-01T10:00:00Z', report: 'Orders' }), true);
  log.record({ printer: 'Zebra', options: {}, at: new Date('2026-10-02T10:00:00Z'), report: 'Labels' });
  const all = log.list();
  assert.deepEqual(all.map((e) => e.printer), ['Zebra', 'HP LaserJet']);
  assert.deepEqual(all[1], {
    at: '2026-10-01T10:00:00.000Z', report: 'Orders', printer: 'HP LaserJet', options: { pageSize: 'A4', rows: 3 },
  });
  assert.ok(s.m.has(PRINT_LOG_KEY));
});

test('no printer known (the browser dialog chose it) is recorded as null, not guessed', () => {
  const log = createPrintLog(memStorage());
  log.record({ printer: '', options: { pageSize: 'Letter' } });
  log.record({ options: {} });
  assert.deepEqual(log.list().map((e) => e.printer), [null, null]);
});

test('the log is capped, dropping the oldest', () => {
  const log = createPrintLog(memStorage(), { max: 3 });
  for (let i = 1; i <= 5; i++) log.record({ printer: `p${i}` });
  assert.deepEqual(log.list().map((e) => e.printer), ['p5', 'p4', 'p3']);
  assert.ok(PRINT_LOG_MAX > 0 && PRINT_LOG_MAX <= 1000);
});

test('only flat scalar options are kept', () => {
  const log = createPrintLog(memStorage());
  const cyclic = {};
  cyclic.self = cyclic;
  log.record({ options: { copies: 2, duplex: true, size: 'A4', none: null, nested: { a: 1 }, fn: () => 1, cyclic } });
  assert.deepEqual(log.list()[0].options, { copies: 2, duplex: true, size: 'A4', none: null });
});

test('a bad time becomes now instead of an invalid date', () => {
  const log = createPrintLog(memStorage());
  log.record({ at: 'not a date' });
  assert.ok(!Number.isNaN(Date.parse(log.list()[0].at)));
});

test('a full or blocked storage never throws: record says it was not stored', () => {
  const throwing = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('QuotaExceeded'); } };
  const log = createPrintLog(throwing);
  assert.equal(log.record({ printer: 'x' }), false);
  assert.deepEqual(log.list(), []);
  const none = createPrintLog(null);
  assert.equal(none.record({ printer: 'x' }), false);
  assert.deepEqual(none.list(), []);
});

test('corrupt stored data reads as an empty log, and the next record replaces it', () => {
  const s = memStorage();
  s.setItem(PRINT_LOG_KEY, '{not json');
  const log = createPrintLog(s);
  assert.deepEqual(log.list(), []);
  log.record({ printer: 'p' });
  assert.equal(log.list().length, 1);
  s.setItem(PRINT_LOG_KEY, JSON.stringify([1, 'x', null, { printer: 'ok' }]));
  assert.deepEqual(log.list(), [{ printer: 'ok' }]);
});
