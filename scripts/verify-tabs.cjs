const puppeteer=require('puppeteer'); const path=require('path'),os=require('os');
const clickText=async(p,t)=>{const h=await p.evaluateHandle((t)=>[...document.querySelectorAll('button,div,span')].find(e=>e.textContent.trim()===t||e.textContent.trim().startsWith(t)),t);const el=h.asElement();if(!el)throw new Error('no '+t);await el.click();};
(async()=>{const b=await puppeteer.launch({headless:'new',args:['--no-sandbox']});const p=await b.newPage();await p.setViewport({width:1500,height:900});
const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.goto('http://localhost:5188',{waitUntil:'networkidle2'});await new Promise(r=>setTimeout(r,800));
await clickText(p,'Databases');await new Promise(r=>setTimeout(r,500));
await clickText(p,'Sample Shop');await new Promise(r=>setTimeout(r,2500));
// open Manage and connect a 2nd connection (Apply Test)
await p.evaluate(()=>{const b=[...document.querySelectorAll('button')].find(x=>/Manage/.test(x.textContent));b&&b.click();});
await new Promise(r=>setTimeout(r,700));
const connected=await p.evaluate(()=>{
  const rows=[...document.querySelectorAll('div')].filter(d=>d.textContent.includes('Apply Test')&&d.querySelector('button[title="Connect"]'));
  const row=rows[rows.length-1]; if(!row)return false; row.querySelector('button[title="Connect"]').click(); return true;
});
await new Promise(r=>setTimeout(r,2500));
const tabs=await p.evaluate(()=>{
  // tab bar tabs: elements containing both a short type chip and a close button
  const closes=[...document.querySelectorAll('button[title="Close tab"]')];
  return closes.length;
});
await p.screenshot({path:path.join(os.tmpdir(),'tabs.png')});
await b.close();
console.log('2nd connected:',connected,'| tab count:',tabs,'| errs:',errs.length?errs.slice(0,3):'none');
if(tabs<2){console.error('FAIL: expected >=2 tabs');process.exit(1);}
console.log('PASS');})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
