const puppeteer=require('puppeteer'); const path=require('path'),os=require('os');
const clickText=async(p,t)=>{const h=await p.evaluateHandle((t)=>[...document.querySelectorAll('button,div,span')].find(e=>e.textContent.trim()===t||e.textContent.trim().startsWith(t)),t);const el=h.asElement();if(!el)throw new Error('no '+t);await el.click();};
(async()=>{const b=await puppeteer.launch({headless:'new',args:['--no-sandbox']});const p=await b.newPage();await p.setViewport({width:1500,height:900});
const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.goto('http://localhost:5188',{waitUntil:'networkidle2'});await new Promise(r=>setTimeout(r,800));
await clickText(p,'Databases');await new Promise(r=>setTimeout(r,500));await clickText(p,'Sample Shop');
await p.waitForFunction(()=>[...document.querySelectorAll('*')].some(e=>e.style&&e.style.width==='232px'),{timeout:12000});
await new Promise(r=>setTimeout(r,400));
// right-click the tree row 'customers' (first 'customers' leaf = tree)
const xy=await p.evaluate(()=>{const el=[...document.querySelectorAll('*')].find(e=>e.children.length===0&&e.textContent.trim()==='customers');const r=el.getBoundingClientRect();return {x:r.x+5,y:r.y+r.height/2};});
await p.mouse.click(xy.x,xy.y,{button:'right'});
await new Promise(r=>setTimeout(r,400));
await p.evaluate(()=>{const btn=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='View data');btn&&btn.click();});
await new Promise(r=>setTimeout(r,1500));
const dataShown=await p.evaluate(()=>document.body.textContent.includes('Ada Lovelace'));
await p.screenshot({path:path.join(os.tmpdir(),'data-browser.png')});
// close modal (Esc-ish: click overlay) then Export SQL
await p.keyboard.press('Escape'); await new Promise(r=>setTimeout(r,200));
await clickText(p,'Export SQL'); await new Promise(r=>setTimeout(r,500));
const exportShown=await p.evaluate(()=>{const pre=document.querySelector('pre');return pre&&/CREATE TABLE/.test(pre.textContent);});
await p.screenshot({path:path.join(os.tmpdir(),'sql-export.png')});
await b.close();
console.log('data rows shown:',dataShown,'| export shown:',exportShown,'| errs:',errs.length?errs.slice(0,3):'none');
if(!dataShown||!exportShown){console.error('FAIL');process.exit(1);}console.log('PASS');})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
