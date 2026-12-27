const puppeteer = require('puppeteer');
const path = require('path'); const os = require('os');
const clickText = async (p, t) => {
  const h = await p.evaluateHandle((t) => [...document.querySelectorAll('button,div,span')].find(e => e.textContent.trim() === t || e.textContent.trim().startsWith(t)), t);
  const el = h.asElement(); if (!el) throw new Error('no text ' + t); await el.click();
};
(async () => {
  const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1440, height: 900 });
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto('http://localhost:5188', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 800));
  await clickText(p, 'Databases'); await new Promise(r => setTimeout(r, 500));
  const opened = await p.evaluate(() => { const b = document.querySelector('button[title^="Manage connections"]'); if (b) { b.click(); return true; } return false; });
  await new Promise(r => setTimeout(r, 900));
  await p.screenshot({ path: path.join(os.tmpdir(), 'conn-manager.png') });
  console.log('Manage opened:', opened);

  // Click the Test (Terminal) button on the broken connection's row by finding its row.
  const tested = await p.evaluate(() => {
    const rows = [...document.querySelectorAll('div')].filter(d => d.textContent.includes('Prod PG (down)') && d.querySelector('button[title="Test connection"]'));
    const row = rows[rows.length - 1];
    if (!row) return false;
    row.querySelector('button[title="Test connection"]').click();
    return true;
  });
  await new Promise(r => setTimeout(r, 4000)); // wait for timeout + diagnostics
  await p.screenshot({ path: path.join(os.tmpdir(), 'conn-diagnostics.png') });

  const hasDiag = await p.evaluate(() => document.body.textContent.includes('Connection refused') || document.body.textContent.includes('CONN_REFUSED') || document.body.textContent.includes('Timed out'));
  await b.close();
  console.log('Tested broken conn:', tested, '| diagnostics shown:', hasDiag);
  console.log('Console errors:', errs.length ? errs.slice(0, 5) : 'none');
  if (!hasDiag) { console.error('FAIL: diagnostics not rendered'); process.exit(1); }
  console.log('PASS');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
