import { fork } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from './ipc.mjs';
import { validCliError, privateRoot } from './platform.mjs';
import { valid } from './session.mjs';

const usage = 'edge.mjs start | status | pages | read PAGE | read-background PAGE | click PAGE REF | scroll PAGE up/down | type PAGE REF (UTF-8 stdin) | pause | resume | end';
async function start(root) {
  const discovery = join(dirname(root), 'Microsoft','Edge','User Data','DevToolsActivePort');
  const child = fork(fileURLToPath(new URL('./owner.mjs', import.meta.url)), [], {
    detached: true, stdio: ['ignore','ignore','ignore','ipc'], execArgv: [], windowsHide: true,
  });
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('Start failed: check status, Edge inspection permission, discovery file and native prompt.'));
      const timer = setTimeout(() => { if (child.connected) child.disconnect(); fail(); }, 50000);
      child.once('error', () => { clearTimeout(timer); fail(); });
      child.once('exit', () => { clearTimeout(timer); fail(); });
      child.once('message', msg => {
        clearTimeout(timer);
        if (!msg.ok) fail(); else resolve({ state: 'active' });
      });
      child.send({ root, discovery });
    });
  } finally { if (child.connected) child.disconnect(); child.unref(); }
}
async function main(args) {
  const [verb] = args;
  if (args.length === 1 && ['help','--help'].includes(verb)) return { usage };
  let text;
  if (verb === 'type') {
    if (process.stdin.isTTY) throw new Error('Type requires bounded UTF-8 stdin.');
    const chunks = []; let size = 0;
    const timer = setTimeout(() => process.stdin.destroy(new Error('Input timed out.')), 5000);
    try {
      for await (const chunk of process.stdin) {
        size += chunk.length; if (size > 8000) throw new Error(usage);
        chunks.push(chunk);
      }
      text = new globalThis.TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    } finally { clearTimeout(timer); }
  }
  if (!(verb === 'start' && args.length === 1) && !valid(args,text)) throw new Error(usage);
  const root = privateRoot();
  if (verb === 'start') return start(root);
  try {
    const reply = await request(root,args,text);
    if (!reply.ok) throw validCliError(reply.error);
    return reply.result;
  } catch (e) {
    if (e.code === 'ENOENT' && verb === 'status') return { state: 'not-ready-or-inactive' };
    throw e;
  }
}
try { console.log(JSON.stringify(await main(process.argv.slice(2)))); }
catch (e) {
  // Never print endpoint/descriptor/packet bytes, raw CDP errors, commands or stack traces.
  const safe = e.safe || [usage, 'Input timed out.', 'Type requires bounded UTF-8 stdin.', 'Windows required.', 'Private Windows IPC directory unavailable.', 'Start failed: check status, Edge inspection permission, discovery file and native prompt.', 'Command timed out; outcome unknown. Do not retry an action blindly.'].includes(e.message);
  console.error(JSON.stringify({ error: safe ? e.message : 'Session unavailable, invalid input, or unsafe IPC state. Check status.' })); process.exitCode = 1;
}
