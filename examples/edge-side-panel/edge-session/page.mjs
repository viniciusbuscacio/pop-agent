/* global document, location, innerWidth, innerHeight, getComputedStyle, NodeFilter, performance, window */
// Serialized functions run only in the selected main frame's CDP isolated world.
// No input is interpolated into source. The returned object lives only as a CDP handle.
export function snapshot(expectedUrl, background = false) {
  if (location.href !== expectedUrl || document.visibilityState !== (background ? 'hidden' : 'visible') || !document.body) throw Error();
  function hit(el, rect) {
    const l = Math.max(0, rect.left), r = Math.min(innerWidth, rect.right);
    const t = Math.max(0, rect.top), b = Math.min(innerHeight, rect.bottom);
    if (!(l < r && t < b)) return false;
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    return el.contains(document.elementFromPoint((l+r)/2, (t+b)/2));
  }
  function describe(el) {
    if (!el.matches('a[href],button,input,textarea') || el.matches(':disabled') || el.closest('[inert]')) return;
    const kind = el.localName, type = el.type;
    if (kind === 'input' && !['text','search','url','email','tel','button','submit','checkbox','radio'].includes(type)) return;
    if (kind === 'a' && !/^https?:$/.test(el.protocol)) return;
    const writable = kind === 'textarea' || (kind === 'input' && ['text','search','url','email','tel'].includes(type));
    if (writable && (el.readOnly || /password|one-time-code|cc-/i.test(el.autocomplete))) return;
    if (!hit(el, el.getBoundingClientRect())) return;
    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || (kind === 'button' || kind === 'a' ? el.innerText : '') || '').slice(0,100);
    return { kind, type, label, writable };
  }
  const nodes = [], elements = [], chunks = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const deadline = performance.now() + 200;
  let count = 0, words = 0, length = 0, n;
  while (count++ < 4000 && performance.now() < deadline && (n = walker.nextNode())) {
    if (n.nodeType === 1 && elements.length < 60) {
      const desc = describe(n);
      if (desc) {
        elements.push(desc);
        nodes.push({ el: n, signature: JSON.stringify([desc, n.href, n.formAction, n.name, n.form?.action]) });
      }
    } else if (n.nodeType === 3 && length < 8000) {
      if (words >= 3200) continue;
      const el = n.parentElement;
      if (!el || el.closest('script,style,noscript,textarea,select,[contenteditable]') || getComputedStyle(el).visibility !== 'visible') continue;
      // Range-level hit testing avoids returning a whole offscreen paragraph.
      const range = document.createRange();
      const s = n.data.slice(0, 2048);
      for (const m of s.matchAll(/\S+/g)) {
        if (++words > 3200 || performance.now() >= deadline) break;
        range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
        if (hit(el, range.getBoundingClientRect())) {
          const word = m[0].slice(0, 8000-length);
          chunks.push(word); length += word.length+1;
          if (length >= 8000) break;
        }
      }
    }
  }
  return { background, doc: document, url: location.href, describe, nodes, view: { text: chunks.join(' '), elements } };
}
export function summary() { return this.view; }
export function scrollPage(direction) {
  if (this.doc !== document || this.url !== location.href || document.visibilityState !== (this.background ? 'hidden' : 'visible') || !['up','down'].includes(direction)) throw Error();
  window.scrollBy({ top: Math.min(1200, innerHeight) * (direction === 'up' ? -1 : 1), behavior: 'instant' });
  return true;
}
export function act(index, verb, text) {
  const item = this.nodes[index];
  if (!item || this.doc !== document || this.url !== location.href || document.visibilityState !== (this.background ? 'hidden' : 'visible')) throw Error();
  const el = item.el;
  const check = () => {
    const desc = this.describe(el);
    if (!el.isConnected || !desc || JSON.stringify([desc, el.href, el.formAction, el.name, el.form?.action]) !== item.signature) throw Error();
    return desc;
  };
  const desc = check();
  if (verb === 'click') {
    if (this.background && (el.target && el.target !== '_self' || el.formTarget && el.formTarget !== '_self' || el.form?.target && el.form.target !== '_self' || document.querySelector('base[target]'))) throw Error();
    el.click();
  }
  else if (verb === 'type' && desc.writable) {
    el.focus({ preventScroll: true }); // focus handlers may detach or redirect
    check();
    if (document.activeElement !== el || !document.execCommand('insertText', false, text)) throw Error();
  } else throw Error();
  return true;
}
