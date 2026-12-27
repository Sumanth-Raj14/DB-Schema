const puppeteer=require('puppeteer'); const path=require('path'),os=require('os');
const clickText=async(p,t)=>{const h=await p.evaluateHandle((t)=>[...document.querySelectorAll('button,div,span')].find(e=>e.textContent.trim()===t||e.textContent.trim().startsWith(t)),t);const el=h.asElement();if(!el)throw new Error('no '+t);await el.click();};
(async()=>{const b=await puppeteer.launch({headless:'new',args:['--no-sandbox']});const p=await b.newPage();await p.setViewport({width:1500,height:900});
const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.goto('http://localhost:5188',{waitUntil:'networkidle2'});await new Promise(r=>setTimeout(r,800));
await clickText(p,'Databases');await new Promise(r=>setTimeout(r,500));await clickText(p,'Sample Shop');
await p.waitForFunction(()=>[...document.querySelectorAll('*')].some(e=>e.style&&e.style.width==='232px'),{timeout:12000});
await new Promise(r=>setTimeout(r,500));
// get the FK handle rect of the first column in the 'customers' node, and the center of 'products' node
const pts=await p.evaluate(()=>{
  const nodes=[...document.querySelectorAll('*')].filter(e=>e.style&&e.style.width==='232px');
  const src=nodes.find(n=>n.textContent.includes('categories'));
  const tgt=nodes.find(n=>n.textContent.includes('products'));
  // find a column row in src; its last child span is the fk handle
  const rows=[...src.querySelectorAll('div')].filter(d=>d.querySelector('span'));
  let handle=null;
  for(const row of rows){const last=row.lastElementChild; if(last&&last.tagName==='SPAN'&&last.offsetWidth>0&&last.offsetWidth<14){handle=last;break;}}
  const hr=handle?handle.getBoundingClientRect():src.getBoundingClientRect();
  const tr=tgt.getBoundingClientRect();
  return {hx:hr.x+hr.width/2,hy:hr.y+hr.height/2,tx:tr.x+tr.width/2,ty:tr.y+tr.height/2};
});
await p.mouse.move(pts.hx,pts.hy); await p.mouse.down();
for(let i=1;i<=8;i++) await p.mouse.move(pts.hx+(pts.tx-pts.hx)*i/8, pts.hy+(pts.ty-pts.hy)*i/8);
await p.mouse.up();
await new Promise(r=>setTimeout(r,500));
const out=await p.evaluate(()=>{const pre=document.querySelector('pre');return{modal:document.body.textContent.includes('New relationship'),ddl:pre?pre.textContent:''};});
await p.screenshot({path:path.join(os.tmpdir(),'relationship.png')});
await b.close();
console.log('rel modal:',out.modal,'| DDL:',JSON.stringify(out.ddl.slice(0,90)),'| errs:',errs.length?errs.slice(0,3):'none');
if(!out.modal){console.error('FAIL: modal not opened');process.exit(1);}
console.log('PASS');})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
