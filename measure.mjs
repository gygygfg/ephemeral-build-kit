import { chromium } from "playwright";
const b = await chromium.launch({args:["--no-sandbox"]});
const p = await b.newPage({viewport:{width:1440,height:900}});
await p.goto(process.env.URL, {waitUntil:"networkidle"});
await p.waitForTimeout(1000);
const out = await p.evaluate(() => {
  const main = document.getElementById("main");
  const cards = [...document.querySelectorAll("#main .card")];
  return { viewport: window.innerWidth, mainWidth: Math.round(main.getBoundingClientRect().width),
    bodyScrollW: document.body.scrollWidth,
    cards: cards.map(c => ({ cls:c.className, w:Math.round(c.getBoundingClientRect().width),
      scrollW:c.scrollWidth, clientW:c.clientWidth, oX:c.scrollWidth>c.clientWidth+2,
      scrollH:c.scrollHeight, clientH:c.clientHeight, oY:c.scrollHeight>c.clientHeight+2 })) };
});
console.log(JSON.stringify(out));
await b.close();
