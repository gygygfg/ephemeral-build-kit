import { chromium } from "playwright";
const b = await chromium.launch({args:["--no-sandbox"]});
const p = await b.newPage({viewport:{width:1600,height:1000}});
await p.goto(process.env.URL, {waitUntil:"load"});
await p.waitForTimeout(1800);
await p.screenshot({path:process.env.OUT});
await b.close();
