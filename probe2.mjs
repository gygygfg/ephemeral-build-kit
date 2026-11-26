import { chromium } from "playwright";
const b = await chromium.launch({args:["--no-sandbox"]});
const p = await b.newPage({viewport:{width:1440,height:900}});
await p.goto(process.env.URL, {waitUntil:"networkidle"});
await p.waitForTimeout(1200);
const out = await p.evaluate(() => {
  const cards = [...document.querySelectorAll("#main .card")];
  // temporarily measure natural width
  const res = cards.map(c => {
    const prev = c.style.width;
    c.style.width = "max-content"; c.style.minWidth = "0";
    const nat = c.getBoundingClientRect().width;
    const tbl = c.querySelector("table");
    const tw = tbl ? tbl.scrollWidth : null;
    c.style.width = prev;
    return { cls:c.className, natural:Math.round(nat), tableScrollW: tw };
  });
  const kpis = document.querySelector(".kpis");
  const pk = kpis.style.width; kpis.style.width="max-content"; kpis.style.minWidth="0";
  const knat = kpis.getBoundingClientRect().width; kpis.style.width=pk;
  return { cards: res, kpisNatural: Math.round(knat) };
});
console.log(JSON.stringify(out,null,2));
await b.close();
