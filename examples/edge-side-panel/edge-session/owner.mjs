import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Connection, discover } from './cdp.mjs';
import { limited, problem, publish, remove, seal, token, unseal } from './ipc.mjs';
import { Session } from './session.mjs';

// Called only by an explicit start. No stale-lock stealing or automatic reconnection.
export async function own(root, connect, ready, cancelled = () => false) {
  const lock = join(root,'active');
  try { mkdirSync(lock, { mode: 0o700 }); } catch { problem('Already starting, active, or stale lock. Try status.'); }
  const id = token(), dir = join(root,id), key = randomBytes(32), seen = new Map();
  let cdp, session, endedReply;
  function changed() {
    publish(join(lock,'session'), JSON.stringify({ id, epoch: session.epoch, key: key.toString('hex'), pid: process.pid }));
  }
  try {
    mkdirSync(dir, { mode: 0o700 });
    cdp = connect(() => session?.lost());
    await cdp.ready(Date.now() + 45000);
    if (cancelled() || cdp.closed) problem('Start interrupted.');
    session = new Session(cdp,changed); changed();
    ready();
    const jobs = new Set();
    async function dispatch(label, packet) {
      const reply = 'out-' + label.slice(3), path = join(dir,reply);
      let value;
      try { value = { ok: true, result: await session.command(packet) }; }
      catch (e) { value = { ok: false, error: e.message }; }
      publish(path, seal(key, reply, value));
      if (value.result?.state === 'ended') endedReply = path;
    }
    while (session.state !== 'ended') {
      const batch = [];
      const now = Date.now();
      for (const [label,expiry] of seen) {
        if (expiry > now) continue;
        remove(join(dir,'out-'+label.slice(3))); seen.delete(label);
      }
      for (const label of readdirSync(dir)) {
        if (!/^in-[a-f0-9]{32}$/.test(label)) continue;
        const path = join(dir,label);
        try {
          const packet = unseal(key,label,limited(path,24000));
          if (!seen.has(label) && seen.size < 256 && Number.isSafeInteger(packet?.until) && packet.until >= now && packet.until <= now + 12000) {
            seen.set(label,packet.until + 1000); batch.push([label,packet]);
          }
        } catch { /* missing, malformed or unauthenticated: do not respond */ }
        finally { remove(path); }
      }
      // Controls preempt operations in the same scan; no CDP action queue or replay.
      const priority = ([,p]) => ['end','pause'].includes(p.args?.[0]) ? 0 : 1;
      for (const [label,p] of batch.sort((a,b) => priority(a)-priority(b))) {
        const job = dispatch(label,p); jobs.add(job); job.then(() => jobs.delete(job), () => { jobs.delete(job); cdp.close(); });
        if (session.state === 'ended') break;
      }
      if (session.state !== 'ended') await sleep(25);
    }
    await Promise.allSettled([...jobs]);
    // The client deletes its encrypted response after consuming it. Allow a brief ACK window.
    const until = Date.now()+1500;
    while (endedReply && readdirSync(dir).includes(endedReply.slice(dir.length+1)) && Date.now()<until) await sleep(25);
  } finally {
    if (session) session.state = 'ended';
    cdp?.close();
    try { rmSync(dir,{ recursive: true, force: true }); } finally { rmSync(lock,{ recursive: true, force: true }); }
  }
}

// No standalone daemon CLI. The launcher forks us with a private inherited IPC channel.
if (process.send && process.argv[1] === import.meta.filename) {
  let acknowledged = false, disconnected = false, opening;
  process.once('disconnect', () => {
    disconnected = true;
    if (!acknowledged) { opening?.close(); process.exitCode = 1; }
  });
  process.once('message', async ({ root, discovery }) => {
    try {
      await own(root, lost => (opening = new Connection(discover(discovery), lost)), () => {
        acknowledged = true; process.send({ ok: true });
      }, () => disconnected);
    } catch {
      if (!acknowledged && process.connected) process.send({ ok: false });
      process.exitCode = 1;
    } finally { if (process.connected) process.disconnect(); }
  });
}
