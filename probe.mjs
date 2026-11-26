import { chromium } from "playwright";
const b = await chromium.launch({args:["--no-sandbox"]});
const p = await b.newPage({viewport:{width:1440,height:900}});
await p.goto(process.env.URL, {waitUntil:"networkidle"});
await p.waitForTimeout(1200);
const out = await p.evaluate(() => {
  const main = document.getElementById("main");
  const kids = [...main.children].map(k => ({ tag:k.tagName, cls:k.className,
    w:Math.round(k.getBoundingClientRect().width), scrollW:k.scrollWidth,
    maxCW:k.style.maxWidth, innerHTML:(k.innerHTML||"").slice(0,60) }));
  // find widest element by scrollWidth in DOM
  let widest={w:0}; document.querySelectorAll("#main *").forEach(e=>{
    if(!e.isConnected) return;
    const sw=e.scrollWidth; if(sw>widest.w){widest={tag:e.tagName,cls:e.className,w:sw,id:e.id};}
  });
  return { mainW:Math.round(main.getBoundingClientRect().width), kids, widest };
});
console.log(JSON.stringify(out,null,2));
await b.close();
