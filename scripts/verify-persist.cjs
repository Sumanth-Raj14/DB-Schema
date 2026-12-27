/*
 * p2-persist: verifies durable, server-backed persistence of the PLC working model
 * AND that undo/redo survives a reload.
 *
 * Strategy (server-backed proof): make TWO edits in the Table Editor (two adds — two
 * are needed because this app's undo becomes available only once historyIndex > 0),
 * wait for the debounced autosave PUT /api/schemas/default/working, then CLEAR
 * localStorage and reload. Because the local cache is gone, the only way the added
 * rows and the enabled Undo button can come back is from the server copy.
 */
const puppeteer = require('puppeteer');
const path = require('path');

const URL = process.env.APP_URL || 'http://localhost:5173';
const SHOT = (n) => path.join(__dirname, `p2-persist-${n}.png`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const readTotal = (p) => p.evaluate(() => {
  const m = document.body.innerText.match(/of\s+(\d+)\s+total/);
  return m ? parseInt(m[1], 10) : null;
});
const undoEnabled = (p) => p.evaluate(() => {
  const b = document.querySelector('button[title^="Undo"]');
  return b ? !b.disabled : null;
});
const clickAddRow = (p) => p.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find(x => /add row/i.test(x.innerText));
  if (!b) throw new Error('no Add Row button');
  b.click();
});
const clickTab = (p, label) => p.evaluate((label) => {
  const el = [...document.querySelectorAll('div,span')].find(e => e.textContent.trim() === label);
  if (!el) throw new Error('no tab ' + label);
  el.click();
}, label);
const clickUndo = (p) => p.evaluate(() => document.querySelector('button[title^="Undo"]').click());

async function pollFor(fn, want, timeout = 12000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await fn();
    if (last === want) return last;
    await sleep(200);
  }
  return last;
}

(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const p = await browser.newPage();
  await p.setViewport({ width: 1500, height: 900 });

  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  // Capture autosave writes to the server working doc.
  const putBodies = [];
  const putStatuses = [];
  p.on('request', r => {
    if (r.method() === 'PUT' && /\/api\/schemas\/default\/working/.test(r.url())) {
      try { putBodies.push(r.postData() || ''); } catch { /* ignore */ }
    }
  });
  p.on('response', r => {
    if (/\/api\/schemas\/default\/working/.test(r.url()) && r.request().method() === 'PUT') {
      putStatuses.push(r.status());
    }
  });

  let failed = false;
  const fail = (msg) => { failed = true; console.error('FAIL:', msg, '| errs:', errs.slice(0, 4)); process.exitCode = 1; };

  try {
  // ── 1. Load + baseline ────────────────────────────────────────────────────
  await p.goto(URL, { waitUntil: 'networkidle2' });
  await pollFor(async () => (await readTotal(p)) != null ? 'ok' : null, 'ok', 15000);
  await sleep(600);
  const baseline = await readTotal(p);
  await p.screenshot({ path: SHOT('01-loaded') });
  console.log('baseline total rows:', baseline);
  if (!baseline || baseline < 1) return fail('could not read baseline row count');

  // ── 2. Two edits (add rows) ───────────────────────────────────────────────
  await clickAddRow(p); await sleep(350);
  await clickAddRow(p); await sleep(350);
  const afterEdit = await readTotal(p);
  console.log('after 2 adds total rows:', afterEdit, '(expected', baseline + 2, ')');
  if (afterEdit !== baseline + 2) return fail(`edit did not register (got ${afterEdit})`);
  console.log('undo enabled after edits:', await undoEnabled(p));
  await p.screenshot({ path: SHOT('02-after-edit') });

  // ── 3. Wait for debounced server autosave (PUT includes history) ──────────
  const sawPersisted = await pollFor(async () => {
    return putBodies.some(b => {
      try { const d = JSON.parse(b).doc; return d && Array.isArray(d.rows) && d.rows.length === baseline + 2 && 'history' in d && 'historyIndex' in d; }
      catch { return false; }
    }) ? 'ok' : null;
  }, 'ok', 8000);
  const okPut = putStatuses.some(s => s === 200);
  console.log('autosave PUT bodies:', putBodies.length, '| statuses:', putStatuses.join(','), '| persisted-with-history:', sawPersisted === 'ok');
  if (sawPersisted !== 'ok') return fail('no autosave PUT carrying the edited rows + history stacks');
  if (!okPut) return fail('autosave PUT did not return 200');

  // ── 4. Clear localStorage so ONLY the server can restore state, then reload ─
  await p.evaluate(() => localStorage.clear());
  const afterClear = await p.evaluate(() => localStorage.length);
  console.log('localStorage entries after clear:', afterClear);
  await p.reload({ waitUntil: 'networkidle2' });

  // ── 5. Reload-survival: rows + undo must return FROM THE SERVER ────────────
  const restoredTotal = await pollFor(() => readTotal(p), baseline + 2, 15000);
  const restoredUndo = await pollFor(() => undoEnabled(p), true, 6000);
  await p.screenshot({ path: SHOT('03-after-reload') });
  console.log('post-reload total rows:', restoredTotal, '| undo enabled:', restoredUndo);
  if (restoredTotal !== baseline + 2) return fail(`edit did NOT survive reload (got ${restoredTotal}, want ${baseline + 2})`);
  if (restoredUndo !== true) return fail('undo/redo stack did NOT survive reload (Undo disabled after reload)');

  // ── 6. Undo works after reload (reverts the survived edits) ────────────────
  await clickUndo(p);
  const afterUndo = await pollFor(async () => (await readTotal(p)) < (baseline + 2) ? 'ok' : null, 'ok', 6000);
  const undoTotal = await readTotal(p);
  await p.screenshot({ path: SHOT('04-after-undo') });
  console.log('after post-reload undo total rows:', undoTotal);
  if (afterUndo !== 'ok') return fail(`undo after reload had no effect (still ${undoTotal})`);

  // ── 7. No-regression: Diagram renders, then back to Table Editor ──────────
  await clickTab(p, 'Diagram'); await sleep(1200);
  const diag = await p.evaluate(() => ({ svg: !!document.querySelector('svg'), nodes: document.querySelectorAll('svg, [class*="box"], [class*="Box"], [class*="node"]').length }));
  await p.screenshot({ path: SHOT('05-diagram') });
  console.log('diagram svg present:', diag.svg, '| candidate elements:', diag.nodes);
  if (!diag.svg) return fail('Diagram did not render an svg layer');

  await clickTab(p, 'Table Editor'); await sleep(800);
  const backTotal = await readTotal(p);
  await p.screenshot({ path: SHOT('06-back-to-table') });
  console.log('back-to-table total rows:', backTotal);
  if (backTotal == null) return fail('Table Editor did not re-render after Diagram');

  const fatal = errs.filter(e => !/favicon|ResizeObserver/i.test(e));
  console.log('page errors:', fatal.length ? fatal.slice(0, 4) : 'none');
  if (fatal.length) return fail('page/console errors present');

  if (!failed) console.log('\nPASS: server-backed persistence + undo/redo survive reload; Table Editor & Diagram OK');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
