/* global chrome, navigator */
// Never infer Google Chrome from the Chrome/ UA token (Edge and many others use it).
export function sidebarBrowser(brands = navigator.userAgentData?.brands ?? []) {
  const has = name => brands.some(entry => entry.brand === name);
  return has('Microsoft Edge') ? 'edge' : has('Google Chrome') ? 'chrome' : has('Chromium') ? 'chromium' : 'unknown';
}

export const tabsPermission = { permissions: ['tabs'] };
export async function snapshot(consented) {
  // Called in the panel document, not a service worker. Never use the last-focused
  // window, enumerate windows, or accept a window ID supplied by the iframe.
  if (chrome.extension.inIncognitoContext || await chrome.tabs.getCurrent()) return undefined;
  const win = await chrome.windows.getCurrent();
  if (win.type !== 'normal' || win.incognito || !Number.isInteger(win.id) || win.id < 0) return undefined;
  const browser = sidebarBrowser();
  if (!consented() || !await chrome.permissions.contains(tabsPermission)) return { browser };
  const tabs = (await chrome.tabs.query({ windowId: win.id, windowType: 'normal' }))
    .filter(tab => tab.windowId === win.id && !tab.incognito).sort((a, b) => a.index - b.index);
  const active = tabs.findIndex(tab => tab.active);
  if (active < 0 || !consented() || !await chrome.permissions.contains(tabsPermission)) return { browser };
  // Keep the active tab even when a very large window needs truncation. Copy only
  // titles; never substitute URL for a missing title, or return a browser Tab object.
  const kept = tabs.slice(0, 512);
  if (active >= kept.length) kept[kept.length - 1] = tabs[active];
  return { browser, tabs: { titles: kept.map(tab => (tab.title ?? '').slice(0, 160)),
    activeIndex: Math.min(active, kept.length - 1), omitted: tabs.length - kept.length } };
}
