import { chromium } from "playwright";
const b = await chromium.launch({args:["--no-sandbox"]});
const p = await b.newPage({viewport:{width:1600,height:1000}});
const errors = [];
p.on("console", m => { if (m.type()==="error") errors.push("[console] "+m.text()); });
p.on("pageerror", e => errors.push("[pageerror] "+e.message));
await p.goto(process.env.URL, {waitUntil:"load"});
await p.waitForTimeout(1800);
const mainLen = await p.evaluate(()=>document.getElementById('main').innerHTML.length);
await p.screenshot({path:process.env.OUT, fullPage:true});
const api = await p.evaluate(async ()=>{
  try { const r = await fetch('/api/form4'); const d = await r.json();
    return {ok:true, daily:d.daily.length, tx:d.transactions.length, kpis:Object.keys(d.kpis)}; }
  catch(e){ return {ok:false, err:String(e)}; }
});
console.log(JSON.stringify({errors, mainLen, api}));
await b.close();
