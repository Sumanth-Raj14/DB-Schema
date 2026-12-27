# Performance Benchmark Recipe

Produces **real** numbers (no estimates) for load time, FPS during pan, interaction
latency, and JS heap at 10 / 100 / 1,000 / 10,000 tables. Uses Puppeteer (already a
devDependency).

## 1. Generate the synthetic models

```bash
for N in 10 100 1000 10000; do
  node scripts/benchmark/generate-schema.mjs $N 12 0.3 > scripts/benchmark/bench-$N.json
done
```

> Note: the 10,000-table model will likely **exceed the localStorage quota** when the app
> tries to persist it — that is itself a finding (PERFORMANCE.md P3). Capture the failure
> mode (quota error / blank load) as a result.

## 2. Start the app

```bash
npm run dev:all        # vite on :5173 + api on :3042
```

## 3. Measure (Puppeteer)

Create `scripts/benchmark/run.mjs`:

```js
import puppeteer from 'puppeteer';
import { readFileSync } from 'fs';

const N = process.argv[2] || '100';
const model = readFileSync(`scripts/benchmark/bench-${N}.json`, 'utf8');

const browser = await puppeteer.launch({ headless: 'new' });
const page = await browser.newPage();
await page.evaluateOnNewDocument((m) => {
  // Inject the model into the same localStorage keys the app reads.
  const d = JSON.parse(m);
  localStorage.setItem('bbf_measurements', JSON.stringify(d.measurements));
  localStorage.setItem('bbf_rows', JSON.stringify(d.rows));
  localStorage.setItem('bbf_config', JSON.stringify(d.config));
}, model);

const t0 = Date.now();
await page.goto('http://localhost:5173', { waitUntil: 'networkidle0' });
const loadMs = Date.now() - t0;

// Switch to diagram tab, then sample FPS during a scripted pan.
await page.evaluate(() => window.__setTab && window.__setTab('diagram')); // expose a hook if needed
await page.tracing.start({ path: `scripts/benchmark/trace-${N}.json`, screenshots: false });
await page.mouse.move(600, 400);
await page.mouse.down();
for (let i = 0; i < 60; i++) { await page.mouse.move(600 + i * 4, 400 + Math.sin(i / 6) * 40); await new Promise(r => setTimeout(r, 16)); }
await page.mouse.up();
await page.tracing.stop();

const heap = await page.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : null);
console.log(`${N},${loadMs},${heap}`);  // append to RESULTS.csv; derive FPS from trace
await browser.close();
```

Run per size and collect:

```bash
echo "tables,loadMs,heapBytes" > scripts/benchmark/RESULTS.csv
for N in 10 100 1000 10000; do node scripts/benchmark/run.mjs $N >> scripts/benchmark/RESULTS.csv; done
```

## 4. Derive FPS

Open each `trace-<N>.json` in Chrome DevTools Performance tab (or parse the trace's
`DrawFrame` events) to compute average/95th-percentile frame time during the pan window.

## 5. Record

Write findings to `scripts/benchmark/RESULTS.md` with the date, machine specs, and the
CSV — so the performance report is backed by dated, reproducible measurements rather than
assumptions.

## Metrics to capture per size
- **Load time** (navigation → interactive)
- **Pan FPS** (avg + p95 frame time)
- **Interaction latency** (click table → properties panel update)
- **JS heap** (used bytes)
- **PNG export time** (trigger export, time to blob)
- **localStorage write time / quota outcome**
