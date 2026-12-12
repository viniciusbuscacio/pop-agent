// Test-only process entry: synthetic transport and a caller-supplied temp directory.
import { appendFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Connection } from '../cdp.mjs';
import { own } from '../owner.mjs';
import { request } from '../ipc.mjs';
const [mode,root,...args] = process.argv.slice(2);
const url = 'https://example.invalid/form';
const info = () => ({ targetId: 'tab', title: 'Sample', type: 'page', url: existsSync(join(root,'navigated')) ? url+'2' : url });
class FakeSocket extends globalThis.EventTarget {
  constructor() {
    super(); appendFileSync(join(root,'connections'), 'open\n');
    globalThis.queueMicrotask(() => this.dispatchEvent(new globalThis.Event(existsSync(join(root,'deny')) ? 'error' : 'open')));
  }
  close() { /* no session recreation */ }
  send(raw) {
    const msg = JSON.parse(raw);
    appendFileSync(join(root,'methods'), msg.method+'\n');
    const results = {
      'Browser.getVersion': {}, 'Target.getTargets': { targetInfos: [info(), { type: 'page', url: 'edge://settings' }] },
      'Target.getTargetInfo': { targetInfo: info() }, 'Target.attachToTarget': { sessionId: 'sid' },
      'Page.getFrameTree': { frameTree: { frame: { id: 'frame', url } } }, 'Target.detachFromTarget': {},
      'Page.createIsolatedWorld': { executionContextId: 42 },
      'Runtime.callFunctionOn': { result: msg.params.executionContextId ? { objectId: 'remote' } : { value: { text: 'Demo', elements: [{ kind: 'input' }] } } },
    };
    if (!(msg.method in results)) throw new Error('unexpected method');
    if (existsSync(join(root,'lose'))) return this.dispatchEvent(new globalThis.Event('close'));
    const deliver = async () => {
      if (msg.method === 'Target.getTargetInfo' && existsSync(join(root,'hold'))) {
        writeFileSync(join(root,'held'),'');
        while (existsSync(join(root,'hold'))) await sleep(10);
      }
      this.dispatchEvent(new globalThis.MessageEvent('message',{ data: JSON.stringify({ id: msg.id, sessionId: msg.sessionId, result: results[msg.method] }) }));
    };
    void deliver();
  }
}
try {
  if (mode === 'owner') await own(root, lost => new Connection(url,lost,FakeSocket), () => { process.send({ ready: true }); process.disconnect(); });
  else console.log(JSON.stringify(await request(root,args,args[0] === 'type' ? 'sample' : undefined)));
} catch { process.exitCode = 1; if (process.connected) process.disconnect(); }
