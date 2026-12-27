const puppeteer = require('puppeteer');
const path = require('path'); const os = require('os');
(async () => {
  const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1440, height: 900 });
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto('http://localhost:5188', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 800));
  // Open the AI assistant modal: prefer a button whose text mentions AI.
  const opened = await p.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => /AI/i.test(b.textContent) && !/wizard/i.test(b.textContent));
    if (btn) { btn.click(); return true; }
    return false;
  });
  await new Promise(r => setTimeout(r, 900));
  await p.screenshot({ path: path.join(os.tmpdir(), 'ai-modal.png') });
  const hasModal = await p.evaluate(() => document.body.textContent.includes('AI Schema Assistant'));
  await b.close();
  console.log('AI button clicked:', opened, '| modal shown:', hasModal);
  console.log('Console errors:', errs.length ? errs.slice(0, 5) : 'none');
})();
