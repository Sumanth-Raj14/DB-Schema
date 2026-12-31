const puppeteer = require('puppeteer');
const path = require('path'); const os = require('os');
const clickText = async (p, t) => {
  const h = await p.evaluateHandle((t) => [...document.querySelectorAll('button,div,span')].find(e => e.textContent.trim() === t || e.textContent.trim().startsWith(t)), t);
  const el = h.asElement(); if (!el) throw new Error('no text ' + t); await el.click();
};
// Find a draggable table node by its title; return its bounding box + style left/top.
const nodeInfo = (p, name) => p.evaluate((name) => {
  // Diagram table-card nodes are the only elements with an inline width of 232px
  // (the node-width constant) — distinguishes them from tree rows and the minimap.
  const nodes = [...document.querySelectorAll('*')].filter(e => e.style && e.style.left && e.style.width === '232px');
  const el = nodes.find(n => n.textContent.includes(name));
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { left: el.style.left, top: el.style.top, cx: r.x + r.width / 2, cy: r.y + 14 };
}, name);

(async () => {
  const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1440, height: 900 });
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto('http://localhost:5188', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 800));
  await clickText(p, 'Databases'); await new Promise(r => setTimeout(r, 500));
  await clickText(p, 'Sample Shop');
  // The tab opens on the table list.
  await (await p.waitForSelector('[title="ER diagram of the live database"]')).click();
  // Poll until the diagram node actually renders (introspect+layout is async).
  await p.waitForFunction(() => [...document.querySelectorAll('*')].some(e => e.style && e.style.width === '232px' && e.textContent.includes('products')), { timeout: 12000 });
  await new Promise(r => setTimeout(r, 400));

  const before = await nodeInfo(p, 'products');
  if (!before) { console.error('FAIL: products node not found'); await b.close(); process.exit(1); }

  // Drag the node header by a screen delta.
  await p.mouse.move(before.cx, before.cy);
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(before.cx + i * 30, before.cy + i * 18);
  await p.mouse.up();
  await new Promise(r => setTimeout(r, 400));

  const after = await nodeInfo(p, 'products');
  await p.screenshot({ path: path.join(os.tmpdir(), 'erd-drag.png') });

  // Reload the page and reconnect to confirm the manual position persisted.
  await p.reload({ waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 800));
  await clickText(p, 'Databases'); await new Promise(r => setTimeout(r, 500));
  await clickText(p, 'Sample Shop');
  // The tab opens on the table list.
  await (await p.waitForSelector('[title="ER diagram of the live database"]')).click();
  await p.waitForFunction(() => [...document.querySelectorAll('*')].some(e => e.style && e.style.width === '232px' && e.textContent.includes('products')), { timeout: 12000 });
  await new Promise(r => setTimeout(r, 400));
  const afterReload = await nodeInfo(p, 'products');

  await b.close();
  const moved = before.left !== after.left || before.top !== after.top;
  const persisted = afterReload && afterReload.left === after.left && afterReload.top === after.top;
  console.log('before:', before.left, before.top, '| after:', after && after.left, after && after.top);
  console.log('after reload:', afterReload && afterReload.left, afterReload && afterReload.top);
  console.log('moved:', moved, '| persisted:', persisted, '| console errors:', errs.length ? errs.slice(0, 4) : 'none');
  if (!moved) { console.error('FAIL: node did not move'); process.exit(1); }
  if (!persisted) { console.error('FAIL: manual position did not persist'); process.exit(1); }
  console.log('PASS');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
