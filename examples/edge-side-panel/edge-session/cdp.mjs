import { limited, problem } from './ipc.mjs';

export function discover(file) {
  const m = /^(\d{1,5})\r?\n(\/devtools\/browser\/[\w-]{1,128})(?:\r?\n)?$/.exec(limited(file, 512).toString('utf8'));
  if (!m || +m[1] < 1 || +m[1] > 65535) problem('Invalid Edge discovery file.');
  return `ws://127.0.0.1:${+m[1]}${m[2]}`;
}

// Only this object owns a socket. Any timeout is terminal; never replay a CDP call.
export class Connection {
  constructor(url, lost, Socket = globalThis.WebSocket) {
    this.socket = new Socket(url);
    this.lost = lost;
    this.pending = new Map(); this.next = 0;
    this.open = new Promise((resolve, reject) => {
      this.rejectOpen = reject;
      this.socket.addEventListener('open', resolve, { once: true });
    });
    this.socket.addEventListener('error', () => this.close());
    this.socket.addEventListener('close', () => this.close());
    this.socket.addEventListener('message', ({ data }) => {
      try {
        const msg = JSON.parse(data);
        if (!msg.id) return; // no domain subscriptions or page event processing
        const wait = this.pending.get(msg.id);
        if (!wait) return;
        if (msg.sessionId !== wait.sessionId) return this.close();
        this.pending.delete(msg.id); clearTimeout(wait.timer);
        if (msg.error) wait.reject(new Error('Edge rejected the request; refresh page handles.'));
        else wait.resolve(msg.result);
      } catch { this.close(); }
    });
  }
  async ready(until) {
    const t = setTimeout(() => this.close(), Math.max(1, until - Date.now()));
    try { await this.open; await this.call('Browser.getVersion', {}, undefined, until); }
    finally { clearTimeout(t); }
  }
  call(method, params, sessionId, until) {
    if (this.closed || Date.now() >= until) problem('Session unavailable or deadline expired.');
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close(), until - Date.now());
      this.pending.set(id, { resolve, reject, timer, sessionId });
      try { this.socket.send(JSON.stringify({ id, method, params, sessionId })); }
      catch { this.close(); }
    });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    const e = new Error('Edge connection closed or refused. No reconnect.');
    this.rejectOpen(e);
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(e); }
    this.pending.clear();
    try { this.socket.close(); } catch { /* already closed */ }
    this.lost();
  }
}
