const puppeteer = require('puppeteer');
const path = require('path'); const os = require('os');
const clickText = async (p, t) => {
  const h = await p.evaluateHandle((t) => [...document.querySelectorAll('button,div,span')].find(e => e.textContent.trim() === t || e.textContent.trim().startsWith(t)), t);
  const el = h.asElement(); if (!el) throw new Error('no text ' + t); await el.click();
};
(async () => {
  const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1500, height: 900 });
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto('http://localhost:5188', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 800));
  await clickText(p, 'Databases'); await new Promise(r => setTimeout(r, 500));
  await clickText(p, 'Sample Shop');
  await p.waitForFunction(() => [...document.querySelectorAll('*')].some(e => e.style && e.style.width === '232px'), { timeout: 12000 });
  await clickText(p, 'Ask AI'); await new Promise(r => setTimeout(r, 700));
  // type a question to confirm the input works
  const ta = await p.$('textarea');
  if (ta) { await ta.type('top 5 customers by total order value'); }
  await new Promise(r => setTimeout(r, 300));
  await p.screenshot({ path: path.join(os.tmpdir(), 'askai.png') });
  const shown = await p.evaluate(() => document.body.textContent.includes('Ask AI') && (document.body.textContent.includes('Generate SQL') || document.body.textContent.includes('AI key')));
  await b.close();
  console.log('Ask AI panel shown:', shown, '| console errors:', errs.length ? errs.slice(0, 4) : 'none');
  if (!shown) { console.error('FAIL'); process.exit(1); }
  console.log('PASS');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
