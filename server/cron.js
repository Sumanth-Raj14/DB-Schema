/**
 * cron.js — parse and evaluate five-field cron expressions.
 *
 * Scheduled jobs need a schedule language, and cron is the one every operator
 * already knows. Written rather than depended on because the whole of what is
 * needed here is "does this expression match this minute", and a dependency
 * that pulls in a timezone database to answer that is a poor trade.
 *
 * Fields: minute hour day-of-month month day-of-week
 *   *          every value
 *   5          exactly 5
 *   1-5        a range
 *   1,3,5      a list
 * /15        every 15th value from the start of the range
 *   1-10/2     stepped range
 *
 * Day-of-week: 0 and 7 both mean Sunday, as in Vixie cron.
 */

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'weekday', min: 0, max: 7 },
];

/** Common shorthands, so a user does not have to remember field order. */
export const CRON_PRESETS = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
};

/**
 * Parse one field into a Set of matching numbers.
 * Throws with a message naming the field, because "invalid cron" alone leaves
 * the user counting field positions.
 */
function parseField(text, { name, min, max }) {
  const out = new Set();
  for (const part of String(text).split(',')) {
    const chunk = part.trim();
    if (!chunk) throw new Error(`The ${name} field has an empty entry.`);

    const [rangePart, stepPart] = chunk.split('/');
    let step = 1;
    if (stepPart !== undefined) {
      step = Number(stepPart);
      if (!Number.isInteger(step) || step < 1) {
        throw new Error(`The ${name} step "${stepPart}" must be a whole number of 1 or more.`);
      }
    }

    let lo;
    let hi;
    if (rangePart === '*') {
      lo = min;
      hi = max;
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-');
      lo = Number(a);
      hi = Number(b);
    } else {
      lo = Number(rangePart);
      hi = stepPart !== undefined ? max : lo; // "5/10" means from 5 to the end
    }

    if (!Number.isInteger(lo) || !Number.isInteger(hi)) {
      throw new Error(`The ${name} field does not understand "${chunk}".`);
    }
    if (lo < min || hi > max || lo > hi) {
      throw new Error(`The ${name} value "${chunk}" is outside ${min}-${max}.`);
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** Parse a full expression. Returns matcher sets, or throws with a reason. */
export function parseCron(expr) {
  const raw = String(expr ?? '').trim();
  if (!raw) throw new Error('A schedule is required.');

  const expanded = CRON_PRESETS[raw.toLowerCase()] || raw;
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(
      `A schedule needs 5 fields (minute hour day month weekday) — got ${parts.length}. `
      + `Try one of: ${Object.keys(CRON_PRESETS).join(', ')}.`);
  }

  const sets = FIELDS.map((f, i) => parseField(parts[i], f));
  // Vixie cron treats 7 as Sunday; normalise so matching only has to check 0.
  if (sets[4].has(7)) sets[4].add(0);

  return {
    expr: expanded,
    minute: sets[0], hour: sets[1], day: sets[2], month: sets[3], weekday: sets[4],
  };
}

/** Whether the expression is valid, without throwing. */
export function isValidCron(expr) {
  try { parseCron(expr); return true; } catch { return false; }
}

/**
 * Does this schedule fire at this moment (to the minute)?
 *
 * Day-of-month and day-of-week are OR'd when BOTH are restricted, which is the
 * historic cron behaviour and surprises people who expect AND — "0 0 1 * 1"
 * means the 1st of the month AND every Monday, not only Mondays that fall on
 * the 1st.
 */
export function matches(parsed, date) {
  const d = date instanceof Date ? date : new Date(date);
  if (!parsed.minute.has(d.getMinutes())) return false;
  if (!parsed.hour.has(d.getHours())) return false;
  if (!parsed.month.has(d.getMonth() + 1)) return false;

  const domRestricted = parsed.day.size < 31;
  const dowRestricted = parsed.weekday.size < 8;
  const domHit = parsed.day.has(d.getDate());
  const dowHit = parsed.weekday.has(d.getDay());

  if (domRestricted && dowRestricted) return domHit || dowHit;
  if (domRestricted) return domHit;
  if (dowRestricted) return dowHit;
  return true;
}

/**
 * The next time this schedule fires after `from`.
 * Scans minute by minute, bounded to four years so an impossible schedule
 * (30 February) returns null rather than looping forever.
 */
export function nextRun(expr, from = new Date()) {
  const parsed = typeof expr === 'string' ? parseCron(expr) : expr;
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);

  const limit = 366 * 4 * 24 * 60;
  for (let i = 0; i < limit; i++) {
    if (matches(parsed, d)) return new Date(d);
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

/** A plain-English rendering, for showing next to the expression. */
export function describeCron(expr) {
  let parsed;
  try { parsed = parseCron(expr); } catch (e) { return e.message; }

  const every = (set, max) => set.size >= max;
  const list = (set) => [...set].sort((a, b) => a - b).join(', ');
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const bits = [];
  if (every(parsed.minute, 60) && every(parsed.hour, 24)) bits.push('every minute');
  else if (every(parsed.hour, 24)) bits.push(`at minute ${list(parsed.minute)} of every hour`);
  else if (parsed.minute.size === 1 && parsed.hour.size === 1) {
    const h = [...parsed.hour][0];
    const m = [...parsed.minute][0];
    bits.push(`at ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  } else bits.push(`at minute ${list(parsed.minute)} past hour ${list(parsed.hour)}`);

  if (parsed.weekday.size < 8) {
    bits.push(`on ${[...parsed.weekday].filter((d) => d < 7).sort().map((d) => DAYS[d]).join(', ')}`);
  }
  if (parsed.day.size < 31) bits.push(`on day ${list(parsed.day)} of the month`);
  if (parsed.month.size < 12) bits.push(`in month ${list(parsed.month)}`);

  return bits.join(' ');
}
