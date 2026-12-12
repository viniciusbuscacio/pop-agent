/* global chrome, window, location, document, localStorage, fetch, AbortSignal */
// Dynamic isolated-world script. Match patterns cannot specify a parent: do
// nothing in browser tabs, other extensions, or nested frames (including Pop's).
(() => {
  const panel = `chrome-extension://${chrome.runtime.id}`;
  if (window === window.top || window.parent !== window.top || location.ancestorOrigins[0] !== panel) return;
  const chat = /^\/chat\/chat-[A-Za-z0-9]{11}$/;
  window.addEventListener('message', function start(event) {
    const { data } = event;
    if (event.source !== window.parent || event.origin !== panel || data?.type !== 'pop-sidebar:start') return;
    if (data.path !== '/' && (typeof data.path !== 'string' || !chat.test(data.path))) return;
    window.removeEventListener('message', start);
    let resume = data.path === '/' ? null : data.path;
    let revision = 0;
    let pending = false;
    const tell = (type, path) => window.parent.postMessage({ type, path }, panel);

    const read = (store, key) => {
      try { return window[store].getItem(key); } catch { return null; }
    };
    function sessionToken() {
      const persistent = read('localStorage', 'pop-agent.persist') === '1';
      return read(persistent ? 'localStorage' : 'sessionStorage', 'pop-agent.token')
        || read(persistent ? 'sessionStorage' : 'localStorage', 'pop-agent.token');
    }
    async function isActive(id) {
      // Use only Pop's own session, *inside* its origin. No credential is
      // copied to panel/extension storage, messaged, logged, or followed
      // through redirects. The PWA owns login, refresh and logout.
      for (let attempt = 0; attempt < 2; attempt++) {
        const owner = sessionToken();
        if (!owner) return null;
        const response = await fetch('/v1/chats?archived=false', {
          headers: { Authorization: `Bearer ${owner}` }, mode: 'same-origin', redirect: 'error',
          cache: 'no-store', signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) return null;
        const { chats } = await response.json();
        if (!Array.isArray(chats) || !chats.every(row => typeof row?.id === 'string' && row.archived === false)) return null;
        if (sessionToken() !== owner) continue; // PWA may renew the token during boot.
        if (chats.some(row => row.id === id)) return true;
        // An offline-started chat may not yet have been adopted by the server.
        const local = JSON.parse(localStorage.getItem('pop-agent.localChats') ?? '[]');
        return Array.isArray(local) ? local.some(row => row?.id === id && row.archived === false) : null;
      }
      return null;
    }
    async function restore() {
      const path = resume;
      if (pending || !path || location.pathname !== '/') return;
      const started = revision;
      pending = true;
      try {
        const active = await isActive(path.slice('/chat/'.length));
        if (active === null || revision !== started || resume !== path || location.pathname !== '/') return;
        resume = null;
        if (active) {
          const link = document.querySelector(`a[data-testid="chat-row"][href="${path}"]`);
          if (link) link.click(); else location.replace(path);
        } else tell('pop-sidebar:missing', path);
      } catch { /* Offline, storage denied, timeout, non-Pop response: keep the candidate. */ }
      finally {
        pending = false;
        if (revision !== started && resume && location.pathname === '/') void restore();
      }
    }

    function navigated() {
      revision++;
      const { pathname, search, hash } = location;
      if (chat.test(pathname) && !search && !hash) {
        resume = null;
        tell('pop-sidebar:chat', pathname);
      } else if (pathname === '/') void restore();
      else if (pathname !== '/login' && pathname !== '/setup' && pathname !== '/recover') resume = null;
    }
    window.navigation.addEventListener('currententrychange', navigated);
    window.addEventListener('online', restore);
    navigated();
  });
})();
