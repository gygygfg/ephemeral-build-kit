import { chromium } from "playwright";
const b = await chromium.launch({args:["--no-sandbox"]});
const p = await b.newPage({viewport:{width:1440,height:1000}});
await p.goto(process.env.URL, {waitUntil:"networkidle"});
await p.waitForTimeout(1500);
await p.screenshot({path:process.env.OUT, fullPage:true});
await b.close();
