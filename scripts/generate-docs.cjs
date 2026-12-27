const puppeteer = require('puppeteer');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, BorderStyle } = require('docx');
const fs = require('fs');
const path = require('path');

const docsDir = path.join(__dirname, '..', 'docs');
const htmlContent = fs.readFileSync(path.join(docsDir, 'USER_GUIDE.html'), 'utf8');

async function generatePDF() {
  console.log('Generating PDF...');
  const browser = await puppeteer.launch({ 
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  const page = await browser.newPage();
  
  await page.setContent(htmlContent, { waitUntil: 'networkidle0' });
  
  const pdfBuffer = await page.pdf({
    format: 'A4',
    printBackground: true,
    margin: { top: '20px', bottom: '20px', left: '20px', right: '20px' }
  });
  
  fs.writeFileSync(path.join(docsDir, 'USER_GUIDE.pdf'), pdfBuffer);
  console.log('✓ PDF generated: docs/USER_GUIDE.pdf');
  
  await browser.close();
}

// Build the DOCX from docs/USER_GUIDE.md, which generate-user-guide.cjs
// derives from the in-app guide component.
//
// This function used to hold a hand-typed copy of the guide — the third copy of
// the same document, and the one that rotted hardest: it still opened with
// "PLC Schema Editor V2" and 2,186 characters describing four tabs, years after
// the app grew live database connectivity, JDBC, reports and a SQL curriculum.
// Hardcoding prose in a generator guarantees it will disagree with the product.
async function generateDOCX() {
  console.log('Generating DOCX...');

  const mdPath = path.join(docsDir, 'USER_GUIDE.md');
  if (!fs.existsSync(mdPath)) {
    throw new Error('docs/USER_GUIDE.md is missing — run `npm run docs:guide` first (it needs the dev server up).');
  }
  const md = fs.readFileSync(mdPath, 'utf8');

  const BRAND = 'DC6621';
  const HEAD_FILL = 'B5BC38';

  // **bold** spans become real runs; everything else is literal text.
  const runs = (text) => text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return new TextRun({ text: part.slice(2, -2), bold: true });
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return new TextRun({ text: part.slice(1, -1), font: 'Consolas' });
    }
    return new TextRun({ text: part });
  });

  const isRow = (l) => l.startsWith('|') && l.endsWith('|');
  const cells = (l) => l.slice(1, -1).split('|').map((c) => c.trim().replace(/\\\|/g, '|'));
  const isDivider = (l) => isRow(l) && /^[\s|:-]+$/.test(l);

  const children = [
    new Paragraph({
      text: 'Schema Editor — User Guide',
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 200, before: 200 },
    }),
    new Paragraph({
      children: [new TextRun({ text: 'Blackbox Factories — Industrial Automation Solutions', color: BRAND, bold: true })],
    }),
    new Paragraph({
      children: [new TextRun({
        text: 'Generated from the in-app guide. Edit src/components/UserGuide.jsx, then run '
            + 'npm run docs:guide followed by npm run docs:build.',
        italics: true, size: 18, color: '666666',
      })],
      spacing: { after: 300 },
    }),
  ];

  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();

    // Skip the markdown file's own front matter: its H1 and the do-not-edit note.
    if (line.startsWith('# ') || line.startsWith('> Generated from') || line.startsWith('> `scripts/')
        || line.startsWith('> and re-run')) continue;
    if (!line) continue;

    if (isRow(line)) {
      const block = [];
      while (i < lines.length && isRow(lines[i].trim())) {
        if (!isDivider(lines[i].trim())) block.push(cells(lines[i].trim()));
        i++;
      }
      i--;
      if (!block.length) continue;
      const width = Math.max(...block.map((r) => r.length));
      const pad = (r) => r.concat(Array(width - r.length).fill(''));
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: block.map((r, ri) => new TableRow({
          children: pad(r).map((c) => new TableCell({
            children: [new Paragraph({ children: runs(c) })],
            shading: ri === 0 ? { fill: HEAD_FILL } : undefined,
          })),
        })),
      }));
      children.push(new Paragraph({ text: '', spacing: { after: 160 } }));
      continue;
    }

    if (line.startsWith('#### ')) {
      children.push(new Paragraph({ text: line.slice(5), heading: HeadingLevel.HEADING_4 }));
    } else if (line.startsWith('### ')) {
      children.push(new Paragraph({ text: line.slice(4), heading: HeadingLevel.HEADING_3 }));
    } else if (line.startsWith('## ')) {
      children.push(new Paragraph({
        text: line.slice(3), heading: HeadingLevel.HEADING_2, spacing: { before: 240 },
      }));
    } else if (line.startsWith('> ')) {
      children.push(new Paragraph({
        children: runs(line.slice(2)),
        indent: { left: 360 },
        border: { left: { style: BorderStyle.SINGLE, size: 12, color: BRAND, space: 8 } },
        spacing: { after: 120 },
      }));
    } else if (line === '---') {
      children.push(new Paragraph({
        text: '',
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CCCCCC', space: 4 } },
        spacing: { after: 160 },
      }));
    } else if (line.startsWith('- ')) {
      children.push(new Paragraph({ children: runs(line.slice(2)), bullet: { level: 0 } }));
    } else if (line.startsWith('_') && line.endsWith('_') && line.length > 2) {
      children.push(new Paragraph({
        children: [new TextRun({ text: line.slice(1, -1), italics: true, color: '666666' })],
        spacing: { after: 120 },
      }));
    } else {
      children.push(new Paragraph({ children: runs(line), spacing: { after: 120 } }));
    }
  }

  const doc = new Document({
    sections: [{ properties: { pageSize: { width: 12240, height: 15840 } }, children }],
  });
  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(path.join(docsDir, 'USER_GUIDE.docx'), buffer);
  console.log('DOCX generated: docs/USER_GUIDE.docx (' + children.length + ' blocks)');
}

async function main() {
  console.log('Generating documentation files...\n');
  await generatePDF();
  await generateDOCX();
  console.log('\n✓ All documentation files generated!');
}

main().catch(console.error);