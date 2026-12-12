/* global document, window */
// Headed Chromium integration check; use xvfb-run on a headless Linux host.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { snapshot, act, scrollPage } from '../page.mjs';
const browser = await chromium.launch({headless:false});
try {
 const ctx=await browser.newContext(); const work=await ctx.newPage();
 await work.setContent('<button onclick="this.textContent=123">Work</button><input type=text><a href="about:blank" target=_blank>Open</a><div style="height:250vh"></div>');
 const front=await ctx.newPage(); await front.setContent('<p>Reader</p>'); await front.bringToFront();
 // Chromium builds may virtualize visibility for automated targets. Use a controlled
 // visibility getter for reproducible lifecycle checks, and assert foreground focus separately.
 await work.evaluate(()=>Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'}));
 const get=()=>work.evaluateHandle(`(${snapshot.toString()})(location.href,true)`);
 const run=(obj,fn,...args)=>obj.evaluate((o, a) => globalThis.eval(`(${a.fn})`).apply(o,a.args),{fn:fn.toString(),args});
 let o=await get(); await run(o,act,0,'click',''); assert.equal(await work.locator('button').textContent(),'123');
 o=await get(); await run(o,act,1,'type','sample'); assert.equal(await work.locator('input').inputValue(),'sample');
 await assert.rejects(run(o,act,2,'click',''));await run(o,scrollPage,'down');assert.ok(await work.evaluate(()=>window.scrollY)>0);
 assert.equal(await front.locator('p').textContent(),'Reader'); assert.equal(await front.evaluate(()=>document.hasFocus()),true);
 await work.evaluate(()=>Object.defineProperty(document,'visibilityState',{value:'visible'})); await assert.rejects(run(o,scrollPage,'down'));
 console.log('Background scoped click/type/scroll, popup refusal, focus and stale visibility checks passed');
} finally {await browser.close();}
