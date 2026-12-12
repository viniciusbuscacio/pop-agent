import { isId, token, problem } from './ipc.mjs';
import { snapshot, summary, act, scrollPage } from './page.mjs';

const verbs = { status: 1, pause: 1, resume: 1, end: 1, pages: 1, read: 2, 'read-background': 2, click: 3, type: 3, scroll: 3 };
export function valid(args, text) {
  return Array.isArray(args) && Object.hasOwn(verbs,args[0]) && verbs[args[0]] === args.length &&
    (args[0] === 'scroll' ? isId(args[1]) && ['up','down'].includes(args[2]) : args.slice(1).every(isId)) && (args[0] === 'type' ? typeof text === 'string' && text.length > 0 && text.length <= 2000 && [...text].every(c => c >= ' ' || '\n\r\t'.includes(c)) : text === undefined);
}
function origin(value) {
  try { const u = new URL(value); if (['http:','https:'].includes(u.protocol) && !u.username && !u.password) return u.origin; } catch { /* not a page */ }
}
export class Session {
  constructor(cdp, changed) {
    this.cdp = cdp; this.changed = changed; this.state = 'active'; this.epoch = token(); this.pages = new Map();
  }
  transition(state) {
    this.state = state; this.epoch = token(); this.pages.clear(); this.refs = undefined; this.changed();
  }
  lost() { if (this.state !== 'ended') this.transition('lost'); }
  async command({ args, text, until, epoch }) {
    if (!valid(args, text) || !Number.isSafeInteger(until) || until < Date.now() || until > Date.now()+12000) problem('Invalid or expired request.');
    const [verb, page, ref] = args;
    if (verb === 'status') return { state: this.state };
    if (verb === 'end') { this.transition('ended'); this.cdp.close(); return { state: 'ended' }; }
    if (epoch !== this.epoch) problem('Session changed; refresh handles.');
    if (verb === 'pause' && this.state === 'active') this.transition('paused');
    else if (verb === 'resume' && this.state === 'paused') this.transition('active');
    if (verb === 'pause' || verb === 'resume') {
      if (!['active','paused'].includes(this.state)) problem('Connection lost. End before a new explicit start.');
      return { state: this.state };
    }
    if (this.busy || this.state !== 'active') problem('Busy, paused or disconnected.');
    this.busy = true;
    const guard = () => { if (this.epoch !== epoch || this.state !== 'active' || until <= Date.now()) problem('Interrupted or expired.'); };
    const call = async (method, params, sid) => { guard(); const r = await this.cdp.call(method, params, sid, until); guard(); return r; };
    try {
      if (verb === 'pages') {
        this.pages.clear(); this.refs = undefined;
        const { targetInfos } = await call('Target.getTargets', { filter: [{ type: 'page' }] });
        const pages = [];
        for (const p of targetInfos) {
          const site = origin(p.url);
          if (!site || p.type !== 'page' || p.subtype) continue;
          const handle = token(); this.pages.set(handle, { id: p.targetId, url: p.url });
          pages.push({ page: handle, origin: site, title: String(p.title).slice(0,120) });
          if (pages.length === 40) break;
        }
        return { pages };
      }
      const p = this.pages.get(page);
      if (!p) problem('Unknown page; run pages.');
      const { targetInfo } = await call('Target.getTargetInfo', { targetId: p.id });
      if (targetInfo.targetId !== p.id || targetInfo.type !== 'page' || targetInfo.subtype || targetInfo.url !== p.url) problem('Page changed; run pages.');
      const invoke = async (fn, params) => {
        const r = await call('Runtime.callFunctionOn', { functionDeclaration: fn.toString(), ...params }, this.sid);
        if (r.exceptionDetails) problem('Page changed, hidden or action unavailable; read again.');
        return r.result;
      };
      if (verb === 'read' || verb === 'read-background') {
        this.refs = undefined;
        if (this.sid) { const old = this.sid; this.sid = undefined; await call('Target.detachFromTarget', { sessionId: old }); }
        guard();
        // Remember even if pause arrives during attach, so the next read can detach it.
        this.sid = (await this.cdp.call('Target.attachToTarget', { targetId: p.id, flatten: true }, undefined, until)).sessionId;
        guard();
        const { frameTree } = await call('Page.getFrameTree', {}, this.sid);
        if (!frameTree.frame?.id || !origin(frameTree.frame.url)) problem('Page changed.');
        const { executionContextId } = await call('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'PopEdgeSession' }, this.sid);
        const { objectId } = await invoke(snapshot, { executionContextId, arguments: [{ value: p.url }, { value: verb === 'read-background' }] });
        if (!objectId) problem('No snapshot available.');
        const { value } = await invoke(summary, { objectId, returnByValue: true });
        const refs = new Map();
        const elements = value.elements.slice(0,60).map((desc,i) => {
          const ref = token(); refs.set(ref,i); return { ref, ...desc };
        });
        this.refs = { page, refs, objectId }; return { text: value.text.slice(0,8000), elements };
      }
      const s = this.refs;
      if (!s || s.page !== page || (verb !== 'scroll' && !s.refs.has(ref))) problem('Stale or wrong-page control; read again.');
      this.refs = undefined; // consume snapshot even on failure; never silently retarget
      const fn = verb === 'scroll' ? scrollPage : act;
      const values = verb === 'scroll' ? [ref] : [s.refs.get(ref), verb, text ?? ''];
      await invoke(fn, { objectId: s.objectId, arguments: values.map(value => ({ value })), returnByValue: true });
      return { performed: verb };
    } finally { this.busy = false; }
  }
}
