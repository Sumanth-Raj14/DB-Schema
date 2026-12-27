/**
 * verify-drivers.mjs — HEAD every pinned jar in server/jdbcCatalog.js against
 * Maven Central.
 *
 * The catalogue promises a one-click download. A version that was never
 * published, or was later removed, turns that into a 404 at the moment a user
 * clicks it — and the unit tests cannot see that, because the coordinates are
 * well-formed either way. This is the check that needs the network, so it lives
 * here rather than in the test suite:
 *
 *   node scripts/verify-drivers.mjs
 *
 * Two deliberate properties, both learned by watching it fail dishonestly:
 *
 * 1. Requests are throttled and retried. Firing forty at once got three
 *    connection resets from Maven Central, and the check reported three missing
 *    jars that were all present on retry. A gate that fails at random trains
 *    people to ignore it, which is worse than not having it.
 *
 * 2. "Could not reach the network" is NOT the same answer as "the jar is not
 *    published", and they exit differently. Reporting a missing driver because
 *    the Wi-Fi dropped would send someone editing coordinates that are correct.
 */
import { JDBC_CATALOG, mavenUrl } from '../server/jdbcCatalog.js';
import { CATALOG } from '../src/utils/engineCatalog.js';

const CONCURRENCY = 6;
const ATTEMPTS = 3;
const BACKOFF_MS = 1200;

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * HEAD one jar. An HTTP status is a real answer and is returned immediately; a
 * transport error is retried, because it says nothing about the artifact.
 */
async function probe(entry) {
  const url = mavenUrl(entry);
  let lastError = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(url, { method: 'HEAD' });
      return { id: entry.id, url, status: res.status, networkError: null };
    } catch (err) {
      lastError = err?.cause?.code || err?.message || 'fetch failed';
      if (attempt < ATTEMPTS) await sleep(BACKOFF_MS * attempt);
    }
  }
  return { id: entry.id, url, status: null, networkError: lastError };
}

/** Run with a small pool so Maven Central does not start resetting us. */
async function probeAll(entries) {
  const out = [];
  const queue = [...entries];
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (;;) {
      const entry = queue.shift();
      if (!entry) return;
      out.push(await probe(entry));
    }
  });
  await Promise.all(workers);
  return out;
}

const results = await probeAll(JDBC_CATALOG);
results.sort((a, b) => a.id.localeCompare(b.id));

const missing = results.filter((r) => r.status !== null && r.status !== 200);
const unchecked = results.filter((r) => r.status === null);
const ok = results.filter((r) => r.status === 200);

for (const r of results) {
  const mark = r.status === 200 ? 'ok  ' : r.status === null ? '????' : 'FAIL';
  process.stdout.write(`${mark}  ${r.id}\n`);
}

process.stdout.write(`\n${ok.length}/${results.length} driver jars reachable\n`);

if (unchecked.length) {
  process.stdout.write(`\nCould not reach Maven Central for ${unchecked.length} of them:\n`);
  for (const r of unchecked) process.stdout.write(`  ${r.id}  (${r.networkError})\n`);
  process.stdout.write('This is a network result, not a verdict on the coordinates.\n');
}

if (missing.length) {
  const affected = CATALOG.filter((e) => missing.some((m) => m.id === e.driverId));
  process.stdout.write('\nPublished nowhere at that version — fix the coordinates or move the engine to byojar:\n');
  for (const m of missing) process.stdout.write(`  ${m.id}  HTTP ${m.status}  ${m.url}\n`);
  if (affected.length) {
    process.stdout.write(`\nEngines that would fail to download: ${affected.map((e) => e.label).join(', ')}\n`);
  }
}

// A genuine 404 fails. A network outage exits 2, so a gate can tell "broken"
// from "not checked" rather than reporting absence it never established.
if (missing.length) process.exit(1);
if (unchecked.length) process.exit(2);

process.stdout.write('\nVERIFY DRIVERS OK\n');
