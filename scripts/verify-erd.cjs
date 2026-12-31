/* Drives the real app to verify the live ERD renders the sample DB. */
const puppeteer = require('puppeteer');
const path = require('path');

const URL = process.env.URL || 'http://localhost:5188';
const OUT = process.env.OUT || path.join(require('os').tmpdir(), 'erd-shot.png');

const clickByText = async (page, text) => {
  const handle = await page.evaluateHandle((t) => {
    const els = [...document.querySelectorAll('button, div, span, a')];
    return els.find((e) => e.textContent.trim() === t || e.textContent.trim().startsWith(t));
  }, text);
  const el = handle.asElement();
  if (!el) throw new Error(`No element with text "${text}"`);
  await el.click();
  return el;
};

(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

  await page.goto(URL, { waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 800));

  // Go to the Databases tab.
  await clickByText(page, 'Databases');
  await new Promise((r) => setTimeout(r, 600));

  // Click the saved connection card to connect (triggers introspection).
  await clickByText(page, 'Sample Shop');
  // The tab opens on the table list.
  await (await page.waitForSelector('[title="ER diagram of the live database"]')).click();
  await new Promise((r) => setTimeout(r, 2500)); // introspect + layout + fit

  // Confirm the live diagram mounted by checking for table node titles.
  const found = await page.evaluate(() => {
    const titles = [...document.querySelectorAll('*')]
      .filter((e) => e.children.length === 0)
      .map((e) => e.textContent.trim());
    return ['products', 'order_items', 'categories', 'customers'].filter((t) => titles.includes(t));
  });

  await page.screenshot({ path: OUT });
  await browser.close();

  console.log('Rendered table nodes found:', JSON.stringify(found));
  console.log('Console errors:', errors.length ? errors.slice(0, 5) : 'none');
  console.log('Screenshot:', OUT);
  if (found.length < 3) { console.error('FAIL: expected ≥3 table nodes'); process.exit(1); }
  console.log('PASS');
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
