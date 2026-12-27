const puppeteer=require('puppeteer'); const path=require('path'),os=require('os');
const clickText=async(p,t)=>{const h=await p.evaluateHandle((t)=>[...document.querySelectorAll('button,div,span')].find(e=>e.textContent.trim()===t||e.textContent.trim().startsWith(t)),t);const el=h.asElement();if(!el)throw new Error('no '+t);await el.click();};
(async()=>{const b=await puppeteer.launch({headless:'new',args:['--no-sandbox']});const p=await b.newPage();await p.setViewport({width:1500,height:900});
const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.goto('http://localhost:5188',{waitUntil:'networkidle2'});await new Promise(r=>setTimeout(r,800));
await clickText(p,'Databases');await new Promise(r=>setTimeout(r,500));await clickText(p,'Sample Shop');
await p.waitForFunction(()=>[...document.querySelectorAll('*')].some(e=>e.style&&e.style.width==='232px'),{timeout:12000});
await new Promise(r=>setTimeout(r,400));
// open edit modal for products (has FK category_id -> categories)
await p.evaluate(()=>{const n=[...document.querySelectorAll('*')].filter(e=>e.style&&e.style.width==='232px').find(x=>x.textContent.includes('products'));n.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));});
await new Promise(r=>setTimeout(r,500));
const hasFkSection=await p.evaluate(()=>document.body.textContent.includes('Foreign keys')&&document.body.textContent.includes('category_id'));
// click the drop (trash) button in the FK row
await p.evaluate(()=>{
  const rows=[...document.querySelectorAll('div')].filter(d=>d.textContent.includes('category_id')&&d.textContent.includes('categories')&&d.querySelector('button'));
  const row=rows[rows.length-1]; row&&row.querySelector('button').click();
});
await new Promise(r=>setTimeout(r,400));
const ddl=await p.evaluate(()=>{const pre=document.querySelector('pre');return pre?pre.textContent:'';});
await p.screenshot({path:path.join(os.tmpdir(),'dropfk.png')});
await b.close();
console.log('FK section:',hasFkSection,'| DDL has DROP CONSTRAINT:',(/DROP CONSTRAINT/.test(ddl)||/cannot drop a foreign key/.test(ddl)),'| errs:',errs.length?errs.slice(0,3):'none');
if(!hasFkSection||!(/DROP CONSTRAINT/.test(ddl)||/cannot drop a foreign key/.test(ddl))){console.error('FAIL');process.exit(1);}console.log('PASS');})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
