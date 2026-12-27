// Cron parsing for scheduled jobs. A schedule that fires at the wrong time is
// worse than one that does not fire at all, so the matching rules — especially
// the day-of-month / day-of-week OR — are pinned here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCron, isValidCron, matches, nextRun, describeCron, CRON_PRESETS } from '../server/cron.js';

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi, 0, 0);

test('a plain expression parses into the right sets', () => {
  const p = parseCron('30 2 * * *');
  assert.deepEqual([...p.minute], [30]);
  assert.deepEqual([...p.hour], [2]);
  assert.equal(p.day.size, 31);
  assert.equal(p.month.size, 12);
});

test('ranges, lists and steps', () => {
  assert.deepEqual([...parseCron('1-5 * * * *').minute], [1, 2, 3, 4, 5]);
  assert.deepEqual([...parseCron('1,3,5 * * * *').minute], [1, 3, 5]);
  assert.deepEqual([...parseCron('*/15 * * * *').minute], [0, 15, 30, 45]);
  assert.deepEqual([...parseCron('0-10/2 * * * *').minute], [0, 2, 4, 6, 8, 10]);
  assert.deepEqual([...parseCron('50/5 * * * *').minute], [50, 55], '"50/5" runs from 50 to the end');
});

test('presets expand', () => {
  for (const [name, expr] of Object.entries(CRON_PRESETS)) {
    assert.equal(parseCron(name).expr, expr, `${name} should expand`);
  }
  assert.equal(parseCron('@DAILY').expr, '0 0 * * *', 'case should not matter');
});

test('a bad expression names the field that is wrong', () => {
  assert.throws(() => parseCron('99 * * * *'), /minute value/);
  assert.throws(() => parseCron('* 99 * * *'), /hour value/);
  assert.throws(() => parseCron('* * 0 * *'), /day value/);
  assert.throws(() => parseCron('* * * 13 *'), /month value/);
  assert.throws(() => parseCron('* * * * 8'), /weekday value/);
  assert.throws(() => parseCron('* * * *'), /needs 5 fields/);
  assert.throws(() => parseCron(''), /required/);
  assert.throws(() => parseCron('*/0 * * * *'), /step/);
  assert.throws(() => parseCron('abc * * * *'), /does not understand/);
});

test('isValidCron does not throw', () => {
  assert.equal(isValidCron('0 0 * * *'), true);
  assert.equal(isValidCron('nonsense'), false);
});

test('matches fires only at the scheduled minute', () => {
  const p = parseCron('30 2 * * *');
  assert.equal(matches(p, at(2026, 5, 10, 2, 30)), true);
  assert.equal(matches(p, at(2026, 5, 10, 2, 31)), false);
  assert.equal(matches(p, at(2026, 5, 10, 3, 30)), false);
});

test('day-of-month and day-of-week are OR-ed when both are restricted', () => {
  // Historic cron behaviour, and the one people get wrong: "1st of the month
  // OR any Monday", not "Mondays that fall on the 1st".
  const p = parseCron('0 0 1 * 1');
  const firstOfMonth = at(2026, 7, 1, 0, 0);            // a Wednesday
  const someMonday = at(2026, 7, 6, 0, 0);              // not the 1st
  const neither = at(2026, 7, 8, 0, 0);
  assert.equal(matches(p, firstOfMonth), true, 'the 1st should fire');
  assert.equal(matches(p, someMonday), true, 'a Monday should fire');
  assert.equal(matches(p, neither), false);
});

test('only day-of-week restricted means weekday only', () => {
  const p = parseCron('0 0 * * 1');
  assert.equal(matches(p, at(2026, 7, 6, 0, 0)), true, 'Monday');
  assert.equal(matches(p, at(2026, 7, 7, 0, 0)), false, 'Tuesday');
});

test('7 and 0 both mean Sunday', () => {
  const sunday = at(2026, 7, 5, 0, 0);
  assert.equal(matches(parseCron('0 0 * * 7'), sunday), true);
  assert.equal(matches(parseCron('0 0 * * 0'), sunday), true);
});

test('nextRun finds the following occurrence', () => {
  const from = at(2026, 5, 10, 2, 31);
  const next = nextRun('30 2 * * *', from);
  assert.equal(next.getDate(), 11, 'today has passed, so tomorrow');
  assert.equal(next.getHours(), 2);
  assert.equal(next.getMinutes(), 30);
});

test('nextRun never returns the moment it was given', () => {
  const now = at(2026, 5, 10, 2, 30);
  const next = nextRun('30 2 * * *', now);
  assert.ok(next.getTime() > now.getTime(), 'a schedule must advance, or a job runs twice');
});

test('nextRun returns null for a date that cannot happen', () => {
  // 30 February. Bounded scanning, not an infinite loop.
  assert.equal(nextRun('0 0 30 2 *', at(2026, 1, 1, 0, 0)), null);
});

test('nextRun crosses a month and a year boundary', () => {
  const next = nextRun('0 0 1 1 *', at(2026, 6, 15, 12, 0));
  assert.equal(next.getFullYear(), 2027);
  assert.equal(next.getMonth(), 0);
  assert.equal(next.getDate(), 1);
});

test('describeCron reads like English', () => {
  assert.match(describeCron('* * * * *'), /every minute/);
  assert.match(describeCron('0 3 * * *'), /03:00/);
  assert.match(describeCron('0 0 * * 1'), /Monday/);
  assert.match(describeCron('*/10 * * * *'), /minute 0, 10, 20, 30, 40, 50/);
});

test('describeCron explains an invalid expression instead of throwing', () => {
  const d = describeCron('99 * * * *');
  assert.match(d, /minute/);
});
