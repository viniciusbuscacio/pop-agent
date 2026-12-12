import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { discover } from '../cdp.mjs';
import { descriptor, publish, request, seal, token, unseal } from '../ipc.mjs';
import { valid } from '../session.mjs';
const fixture = fileURLToPath(new URL('./fixture.mjs',import.meta.url));
const tmp = t => { const d = mkdtempSync(join(tmpdir(),'edge-session-check-')); t.after(() => rmSync(d,{ recursive:true, force:true })); return d; };
function owner(t,d) {
  const p = fork(fixture,['owner',d],{ stdio: ['ignore','ignore','inherit','ipc'], execArgv: [] });
  t.after(() => p.kill());
  return { ready: once(p,'message'), exit: once(p,'exit') };
}
async function cli(d,...args) {
  return JSON.parse((await promisify(execFile)(process.execPath,[fixture,'client',d,...args], { timeout: 14000 })).stdout);
}
async function waitFor(check) {
  const until = Date.now()+4000;
  while (!check()) { assert.ok(Date.now()<until,'condition deadline'); await sleep(10); }
}
const connections = d => readFileSync(join(d,'connections'),'utf8');
const methods = d => readFileSync(join(d,'methods'),'utf8');

test('strict local discovery and bounded allowlist', t => {
  const f = join(tmp(t),'DevToolsActivePort');
  writeFileSync(f,'9222\r\n/devtools/browser/demo-1\r\n'); assert.equal(discover(f), 'ws://127.0.0.1:9222/devtools/browser/demo-1');
  for (const s of ['65536\n/devtools/browser/a','80\n//host/x','80\n/devtools/browser/x?other','0\n/devtools/browser/x','80\n/devtools/browser/../file']) { writeFileSync(f,s); assert.throws(()=>discover(f)); }
  for (const args of [['eval','alert(1)'],['read','rawTarget'],['click',token(),'#form'],['scroll',token(),'1000'],['status','extra'], ['__proto__']]) assert.equal(valid(args),false);
  assert.equal(valid(['type',token(),token()],'a'.repeat(2001)),false);
});

test('authentication binds request, reply, key, filename and ciphertext', () => {
  const k = randomBytes(32), bytes = seal(k,'in-1',{ text:'not plaintext' });
  assert.ok(!bytes.includes('not plaintext')); assert.deepEqual(unseal(k,'in-1',bytes), { text:'not plaintext' });
  for (const label of ['out-1','in-2']) assert.throws(()=>unseal(k,label,bytes));
  assert.throws(()=>unseal(randomBytes(32),'in-1',bytes)); bytes[28] ^= 1; assert.throws(()=>unseal(k,'in-1',bytes));
});

test('independent command processes share one owner; stale, busy, interrupted and unauthenticated requests fail closed', {timeout:25000}, async t => {
  const d=tmp(t), p=owner(t,d); await p.ready;
  assert.equal(methods(d),'Browser.getVersion\n');
  const duplicate=owner(t,d); assert.equal((await duplicate.exit)[0],1);
  const list = async () => (await cli(d,'pages')).result.pages[0].page;
  const read = async page => (await cli(d,'read',page)).result.elements[0].ref;
  const page = await list(); let ref=await read(page);
  assert.equal((await cli(d,'click',page,ref)).result.performed,'click');
  assert.equal((await cli(d,'click',page,ref)).ok,false);
  await read(page); assert.equal((await cli(d,'scroll',page,'down')).result.performed,'scroll');
  ref=await read(page); assert.equal((await cli(d,'type',page,ref)).result.performed,'type');
  ref=await read(page);
  writeFileSync(join(d,'navigated'),''); assert.equal((await cli(d,'click',page,ref)).ok,false); rmSync(join(d,'navigated'));
  writeFileSync(join(d,'hold'),''); const interrupted=cli(d,'click',page,ref);
  await waitFor(()=>existsSync(join(d,'held')));
  assert.equal((await cli(d,'pages')).ok,false); const beforePause=methods(d);
  assert.equal((await cli(d,'pause')).result.state,'paused');
  assert.equal((await cli(d,'read',page)).ok,false);
  assert.equal((await cli(d,'resume')).result.state,'active');
  rmSync(join(d,'hold')); assert.equal((await interrupted).ok,false);
  assert.equal(methods(d),beforePause); assert.equal((await cli(d,'read',page)).ok,false);
  const desc=descriptor(d), label='in-'+token(), bad=join(desc.dir,label);
  publish(bad,seal(randomBytes(32),label,{ args:['end'], epoch:desc.epoch, until:Date.now()+1000 }));
  await waitFor(()=>!existsSync(bad)); assert.equal((await cli(d,'status')).result.state,'active');
  assert.equal((await cli(d,'end')).result.state,'ended'); assert.equal((await p.exit)[0],0);
  assert.equal(connections(d),'open\n'); assert.deepEqual((await import('node:fs')).readdirSync(d).sort(),['connections','held','methods']);
});

test('native refusal and socket loss never reconnect or resume', { timeout:10000 }, async t => {
  const d=tmp(t); writeFileSync(join(d,'deny'),'');
  const denied=owner(t,d); assert.equal((await denied.exit)[0],1); assert.equal(existsSync(join(d,'active')),false);
  await assert.rejects(request(d,['status'])); assert.equal(connections(d),'open\n');
  rmSync(join(d,'deny')); const p=owner(t,d); await p.ready;
  writeFileSync(join(d,'lose'),''); assert.equal((await cli(d,'pages')).ok,false);
  assert.equal((await cli(d,'status')).result.state,'lost');
  assert.equal((await cli(d,'resume')).ok,false); assert.equal((await cli(d,'pages')).ok,false);
  await cli(d,'end'); assert.equal((await p.exit)[0],0); assert.equal(connections(d),'open\nopen\n');
});

test('the scoped DOM action activates only its retained element and rechecks focus before inserting text', async t => {
  const { act } = await import('../page.mjs');
  const el = { isConnected: true, click() { calls.push('click'); }, focus() { calls.push('focus'); globalThis.document.activeElement = this; } };
  const desc={kind:'input',type:'text',label:'Find',writable:true}, calls=[];
  globalThis.document = {visibilityState:'visible', execCommand: (...args) => {calls.push(args); return true;}};
  globalThis.location = {href:'https://example.invalid/'};
  t.after(()=>{delete globalThis.document; delete globalThis.location;});
  const ctx={doc:globalThis.document, url:globalThis.location.href, describe:()=>desc, nodes:[{el,signature:JSON.stringify([desc,null,null,null,null])}]};
  act.call(ctx,0,'click',''); act.call(ctx,0,'type','plain text');
  assert.deepEqual(calls,['click','focus',['insertText',false,'plain text']]);
  el.focus=()=>{globalThis.document.activeElement={};}; assert.throws(()=>act.call(ctx,0,'type','wrong target'));
  globalThis.document.visibilityState='hidden'; assert.throws(()=>act.call(ctx,0,'click',''));
  globalThis.document.visibilityState='visible'; el.isConnected=false; assert.throws(()=>act.call(ctx,0,'click',''));
  assert.equal(calls.length,3);
});

test('production owner makes only one native WebSocket handshake on refusal', {timeout:5000}, async t => {
  // An ephemeral loopback mock stands in for Edge here only. Production never listens.
  const { createServer } = await import('node:http');
  const d = tmp(t), server = createServer(); let upgrades = 0;
  server.on('upgrade', (_req,socket) => { upgrades++; socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); });
  server.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const discovery=join(d,'DevToolsActivePort'); writeFileSync(discovery,`${server.address().port}\n/devtools/browser/test`);
  const p=fork(fileURLToPath(new URL('../owner.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc'],execArgv:[]});
  t.after(()=>p.kill()); const response=once(p,'message'), exit=once(p,'exit'); p.send({root:d,discovery});
  assert.deepEqual((await response)[0],{ok:false}); assert.equal((await exit)[0],1); assert.equal(upgrades,1); assert.equal(existsSync(join(d,'active')),false);
});

test('CDP deadlines close a stalled socket, invalidate all in-flight calls and never retry', async () => {
  const {Connection} = await import('../cdp.mjs'); let closed=0, sent=0;
  class Stall extends globalThis.EventTarget {
    constructor() { super(); globalThis.queueMicrotask(()=>this.dispatchEvent(new globalThis.Event('open'))); }
    send() { sent++; }
    close() { closed++; }
  }
  const c=new Connection('mock',()=>{},Stall);
  await assert.rejects(c.ready(Date.now()+40)); assert.equal(closed,1); assert.equal(sent,1);
  assert.throws(()=>c.call('Browser.getVersion',{},undefined,Date.now()+100)); assert.equal(sent,1);
});
