// The private, local NTFS directory is the IPC transport. No network or pipe listener.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, openSync, fstatSync, readSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const token = () => randomBytes(16).toString('hex');
export const isId = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
export const problem = (message) => { throw new Error(message); };
export const remove = (path) => rmSync(path, { force: true });
export function limited(path, limit) {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    if (size > limit) problem('Oversize file.');
    const bytes = Buffer.alloc(size);
    if (readSync(fd, bytes, 0, size, 0) !== size) problem('Incomplete file.');
    return bytes;
  } finally { closeSync(fd); }
}
export function publish(path, bytes) {
  const tmp = path + '.' + token() + '.tmp';
  try { writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 }); renameSync(tmp, path); }
  finally { remove(tmp); }
}
// Bind each encrypted packet to its direction and random filename/request ID.
export function seal(key, label, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(label));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
}
export function unseal(key, label, bytes) {
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12));
  cipher.setAuthTag(bytes.subarray(12,28));
  cipher.setAAD(Buffer.from(label));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
}
export function descriptor(root) {
  const d = JSON.parse(limited(join(root, 'active', 'session'), 1024));
  if (!isId(d.id) || !isId(d.epoch) || !/^[a-f0-9]{64}$/.test(d.key)) problem('Invalid descriptor.');
  return { ...d, key: Buffer.from(d.key, 'hex'), dir: join(root, d.id) };
}
export async function request(root, args, text, ttl = 10000) {
  const d = descriptor(root);
  const id = token(), label = 'in-' + id, reply = 'out-' + id;
  const input = join(d.dir, label), output = join(d.dir, reply), until = Date.now() + ttl;
  publish(input, seal(d.key, label, { epoch: d.epoch, args, text, until }));
  try {
    while (Date.now() < until) {
      try { return unseal(d.key, reply, limited(output, 256 * 1024)); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      await sleep(25);
    }
    problem('Command timed out; outcome unknown. Do not retry an action blindly.');
  } finally { remove(input); remove(output); }
}
