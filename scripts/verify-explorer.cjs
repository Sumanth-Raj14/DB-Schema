const puppeteer = require('puppeteer');
const path = require('path');
const os = require('os');
const clickText = async (p, t, dbl = false) => {
  const h = await p.evaluateHandle((t) => [...document.querySelectorAll('button,div,span')].find(e => e.textContent.trim() === t || e.textContent.trim().startsWith(t)), t);
  const el = h.asElement(); if (!el) throw new Error('no text ' + t);
  dbl ? await el.click({ clickCount: 2 }) : await el.click();
};
(async () => {
  const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1440, height: 900 });
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto('http://localhost:5188', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 800));
  await clickText(p, 'Databases'); await new Promise(r => setTimeout(r, 500));
  await clickText(p, 'Sample Shop'); await new Promise(r => setTimeout(r, 2500));

  // Tree rows present?
  const treeLabels = await p.evaluate(() => [...document.querySelectorAll('*')].filter(e => e.children.length === 0).map(e => e.textContent.trim()));
  const expects = ['Tables', 'Views', 'orders', 'customers', 'products'];
  const present = expects.filter(t => treeLabels.includes(t));
  await p.screenshot({ path: path.join(os.tmpdir(), 'explorer-split.png') });

  // Double-click a table in the tree to focus it in the diagram.
  try { await clickText(p, 'customers', true); } catch {}
  await new Promise(r => setTimeout(r, 900));
  await p.screenshot({ path: path.join(os.tmpdir(), 'explorer-focus.png') });

  await b.close();
  console.log('Tree labels present:', JSON.stringify(present));
  console.log('Console errors:', errs.length ? errs.slice(0, 5) : 'none');
  if (present.length < 4) { console.error('FAIL: tree not rendered'); process.exit(1); }
  console.log('PASS');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
