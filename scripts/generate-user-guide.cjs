/**
 * generate-user-guide.cjs — build docs/USER_GUIDE.{html,md} from the in-app guide.
 *
 * The guide used to exist twice: once as `src/components/UserGuide.jsx` (shown
 * inside the app) and once as a hand-maintained `docs/USER_GUIDE.html` that
 * generate-docs.cjs turned into the PDF and DOCX. Predictably the second copy
 * rotted — it sat at v2.0 describing a PLC register editor while the in-app one
 * had grown to cover live databases, JDBC, forms, reports and an 81-lesson
 * curriculum. A reader of the shipped PDF was getting a guide to a product that
 * no longer existed.
 *
 * So the component is now the single source. This renders the real thing in a
 * real browser and captures the result, which also means the shipped guide can
 * never again describe features the app does not have.
 *
 * Usage:  node scripts/generate-user-guide.cjs          (needs the dev server up)
 *         URL=http://localhost:5175 node scripts/generate-user-guide.cjs
 */
const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

const URL = process.env.URL || 'http://localhost:5175/';
const docsDir = path.join(__dirname, '..', 'docs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 1000 });

  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));

  console.log('Loading', URL);
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 90000 });
  await wait(2000);

  // Reach the guide the way a user does: Learn -> User guide.
  const opened = await page.evaluate(() => {
    const byText = (re) => [...document.querySelectorAll('button,a,[role=tab],li')]
      .find((e) => re.test((e.textContent || '').trim()));
    const learn = byText(/^Learn$/i);
    if (learn) learn.click();
    return true;
  });
  await wait(1200);
  await page.evaluate(() => {
    const g = [...document.querySelectorAll('button,a,[role=tab],li')]
      .find((e) => /^User guide$/i.test((e.textContent || '').trim()));
    if (g) g.click();
  });
  await wait(2500);

  const found = await page.evaluate(() => document.body.innerText.includes('Welcome to the Schema Editor'));
  if (!found) throw new Error('the guide did not render — is the dev server up and the Learn tab reachable?');
  console.log('Guide rendered:', opened);

  // Grab the guide subtree plus the app's own stylesheets, so the standalone
  // file looks exactly like what the user sees rather than an approximation.
  const { html, css, title } = await page.evaluate(() => {
    // Anchor on the welcome banner's own class, not on text: querySelectorAll
    // returns document order, so matching by textContent finds the outermost
    // ancestor that *contains* the banner — which is the whole app chrome.
    const banner = document.querySelector('[class*="guideWelcome"]');
    const root = banner.parentElement; // UserGuide's own <div className={styles.tabContent}>
    const sheets = [...document.styleSheets].map((s) => {
      try {
        return [...s.cssRules].map((r) => r.cssText).join('\n');
      } catch {
        return ''; // cross-origin sheet; nothing we need lives there
      }
    }).join('\n');
    return { html: root.innerHTML, css: sheets, title: document.title || 'User Guide' };
  });

  // Icons are inline SVG from lucide, so they survive. Interactive affordances
  // do not: strip anything that would look clickable on paper.
  const cleaned = html
    .replace(/<button\b[^>]*>/gi, '<span class="wasbtn">')
    .replace(/<\/button>/gi, '</span>');

  const page1 = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>User Guide — Schema Editor</title>
<style>
/* Captured from the running application on ${new Date().toISOString().slice(0, 10)}. */
${css}
/* Standalone-document overrides: the app supplies a dark chrome around this
   subtree that does not exist here, and paper is white. */
:root { color-scheme: light; }
body { margin: 0; background: #fff; color: #0f172a;
       font: 14px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
.guide-doc { max-width: 1100px; margin: 0 auto; padding: 32px 28px 64px; }
.guide-doc a { color: #1d4ed8; }
.wasbtn { display: inline; }
@media print {
  .guide-doc { max-width: none; padding: 0; }
  h2, h3 { page-break-after: avoid; }
  table, pre, figure { page-break-inside: avoid; }
}
</style>
</head>
<body>
<div class="guide-doc">
${cleaned}
</div>
</body>
</html>
`;

  fs.writeFileSync(path.join(docsDir, 'USER_GUIDE.html'), page1, 'utf8');
  console.log('docs/USER_GUIDE.html   ', (page1.length / 1024).toFixed(1) + 'KB');

  // A markdown twin for anyone reading in a terminal or a repo browser.
  const md = await page.evaluate(() => {
    const root = document.querySelector('[class*="guideWelcome"]').parentElement;
    const out = [];
    const push = (s) => out.push(s);
    const flat = (el) => (el.innerText || '').trim().replace(/\s*\n\s*/g, ' ');
    // CSS-module class names are hashed, so match on the stem.
    const has = (el, stem) => (typeof el.className === 'string')
      && el.className.split(/\s+/).some((c) => c.includes(stem));

    const table = (el) => {
      const rows = [...el.querySelectorAll('tr')]
        .map((tr) => [...tr.children].map((td) => flat(td).replace(/\|/g, '\\|')));
      if (!rows.length) return;
      push('');
      push('| ' + rows[0].join(' | ') + ' |');
      push('|' + rows[0].map(() => ' --- ').join('|') + '|');
      for (const r of rows.slice(1)) push('| ' + r.join(' | ') + ' |');
      push('');
    };

    const walk = (el) => {
      for (const c of el.children) {
        const tag = c.tagName.toLowerCase();
        const txt = flat(c);
        if (!txt && tag !== 'table') continue;

        if (tag === 'table' || has(c, 'guideTable')) { table(c); continue; }
        if (has(c, 'guideWelcomeTitle')) { push('\n## ' + txt + '\n'); continue; }
        if (has(c, 'guideSectionTitle')) { push('\n## ' + txt + '\n'); continue; }
        if (has(c, 'guideSectionSub')) { push('_' + txt + '_\n'); continue; }
        if (has(c, 'guideHeader')) { push('\n### ' + txt + '\n'); continue; }
        if (has(c, 'guideStepTitle')) { push('\n**' + txt + '**  '); continue; }
        if (has(c, 'guideStepDesc')) { push(txt + '\n'); continue; }
        if (has(c, 'guideGlossaryTerm')) { push('\n**' + txt + '** — '); continue; }
        if (has(c, 'guideGlossaryDef')) { push(txt + '\n'); continue; }
        if (has(c, 'guideTip') || has(c, 'guideCallout')) { push('\n> ' + txt + '\n'); continue; }
        if (has(c, 'guideDivider')) { push('\n---\n'); continue; }
        if (tag === 'li') { push('- ' + txt); continue; }
        if (tag === 'code' || tag === 'pre') { push('\n```\n' + txt + '\n```\n'); continue; }
        // A leaf, or an element whose children are only inline formatting, is a
        // paragraph. Descending into those would emit each <strong> on its own
        // line and drop the prose between them.
        const INLINE = new Set(['strong', 'em', 'b', 'i', 'code', 'span', 'br', 'a', 'small', 'u']);
        const inlineOnly = c.childElementCount > 0
          && [...c.children].every((k) => INLINE.has(k.tagName.toLowerCase()));
        if (c.childElementCount === 0 || inlineOnly) { push(txt + '\n'); continue; }
        if (has(c, 'guideText')) { push(txt + '\n'); continue; }
        walk(c);
      }
    };
    walk(root);
    // Collapse the runs of blank lines the class-driven pushes leave behind.
    return out.join('\n').replace(/\n{3,}/g, '\n\n');
  });

  const mdDoc = `# User Guide — Schema Editor\n\n`
    + `> Generated from the in-app guide (\`src/components/UserGuide.jsx\`) by\n`
    + `> \`scripts/generate-user-guide.cjs\`. Do not edit by hand — edit the component\n`
    + `> and re-run \`npm run docs:guide\`.\n\n`
    + md + '\n';
  fs.writeFileSync(path.join(docsDir, 'USER_GUIDE.md'), mdDoc, 'utf8');
  console.log('docs/USER_GUIDE.md     ', (mdDoc.length / 1024).toFixed(1) + 'KB');

  if (errors.length) console.log('page errors:', errors.slice(0, 3));
  await browser.close();
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
