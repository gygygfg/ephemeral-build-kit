import { chromium } from "playwright";
const b = await chromium.launch({args:["--no-sandbox"]});
const p = await b.newPage({viewport:{width:1440,height:1000}});
p.on("console", m => console.log("[console]", m.type(), m.text()));
p.on("pageerror", e => console.log("[pageerror]", e.message));
await p.goto(process.env.URL, {waitUntil:"networkidle"});
await p.waitForTimeout(1500);
console.log("main html length:", await p.evaluate(()=>document.getElementById('main').innerHTML.length));
await b.close();
