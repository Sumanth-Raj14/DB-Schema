const puppeteer=require('puppeteer'); const path=require('path'),os=require('os');
const clickText=async(p,t)=>{const h=await p.evaluateHandle((t)=>[...document.querySelectorAll('button,div,span')].find(e=>e.textContent.trim()===t||e.textContent.trim().startsWith(t)),t);const el=h.asElement();if(!el)throw new Error('no '+t);await el.click();};
(async()=>{const b=await puppeteer.launch({headless:'new',args:['--no-sandbox']});const p=await b.newPage();await p.setViewport({width:1500,height:900});
const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.goto('http://localhost:5188',{waitUntil:'networkidle2'});await new Promise(r=>setTimeout(r,800));
await clickText(p,'Databases');await new Promise(r=>setTimeout(r,500));await clickText(p,'Sample Shop');
await p.waitForFunction(()=>[...document.querySelectorAll('*')].some(e=>e.style&&e.style.width==='232px'),{timeout:12000});
await new Promise(r=>setTimeout(r,400));
await p.evaluate(()=>{const n=[...document.querySelectorAll('*')].filter(e=>e.style&&e.style.width==='232px').find(x=>x.textContent.includes('customers'));n.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));});
await new Promise(r=>setTimeout(r,500));
// Drive the React-controlled table-name input via the native setter + input event → rename DDL.
const ddl=await p.evaluate(()=>{
  const inp=[...document.querySelectorAll('input')].find(i=>i.value==='customers');
  if(!inp) return 'NO_INPUT';
  const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
  setter.call(inp,'clients'); inp.dispatchEvent(new Event('input',{bubbles:true}));
  return null;
});
await new Promise(r=>setTimeout(r,300));
const out=await p.evaluate(()=>{const pre=document.querySelector('pre');return{modal:document.body.textContent.includes('Edit table'),cols:[...document.querySelectorAll('input')].some(i=>i.value==='email'),ddl:pre?pre.textContent:''};});
await p.screenshot({path:path.join(os.tmpdir(),'edit-table.png')});
await b.close();
console.log('modal:',out.modal,'| has column inputs:',out.cols,'| DDL:',JSON.stringify(out.ddl.slice(0,70)),'| errs:',errs.length?errs.slice(0,3):'none');
if(!out.modal||!/RENAME TO/.test(out.ddl)){console.error('FAIL');process.exit(1);}
console.log('PASS');})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
