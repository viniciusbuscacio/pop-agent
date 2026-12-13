// @vitest-environment happy-dom
/* global document, localStorage, Event, MessageEvent, window, chrome */
import manifest from './extension/manifest.json';
import panelHtml from './extension/panel.html?raw';
import { beforeEach, expect, it, vi } from 'vitest';
import { popTarget } from './extension/target.mjs';

const chat = 'https://pop.example:8787/chat/chat-012345abcDE';

it('accepts HTTPS home and current Pop chat routes, including explicit ports', () => {
  expect(popTarget('https://POP.example')).toBe('https://pop.example/');
  expect(popTarget('https://[::1]:8787/')).toBe('https://[::1]:8787/');
  expect(popTarget(chat)).toBe(chat);
});

it('rejects unsafe schemes, credentials, query/fragment data and disguised or unrelated routes', () => {
  for (const value of [null, '', 'http://pop.example', 'javascript:alert(1)', 'edge://inspect', '//other.example',
    'https://user:pass@pop.example', 'https://@pop.example', `${chat}?ticket=secret`, `${chat}#secret`,
    `${chat}?`, `${chat}#`, 'https://pop.example/settings', 'https://pop.example/v1/../',
    'https://pop.example/%2e%2e/', 'https://pop.example/chat/chat-abc', 'https://pop.example\\@other.example',
    'https://pop.example\n', 'https://pop.example:99999', 'https://pop.example/chat/CHAT-012345abcDE']) {
    expect(popTarget(value)).toBeNull();
  }
});

it('has no required site access, tab/read-navigation permissions, static content scripts or panel fetch access', () => {
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.permissions).toEqual(['sidePanel', 'scripting']);
  expect(manifest.optional_permissions).toEqual(['tabs']);
  expect(manifest.incognito).toBe('not_allowed');
  expect(manifest.optional_host_permissions).toEqual(['https://*/*']);
  for (const field of ['host_permissions', 'content_scripts', 'externally_connectable', 'web_accessible_resources']) {
    expect(manifest).not.toHaveProperty(field);
  }
  expect(manifest.side_panel.default_path).toBe('panel.html');
  expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'none'");
});

const el = (id) => document.getElementById(id);
const origin = new URL(chat).origin;
const next = `${origin}/chat/chat-22222222222`;
const boot = async () => {
  vi.resetModules();
  document.body.innerHTML = panelHtml.split('<body>')[1].split('</body>')[0];
  await import('./extension/panel.mjs');
};
const save = (value) => {
  el('address').value = value;
  el('setup').dispatchEvent(new Event('submit', { cancelable: true }));
};
const send = (data, source = el('view').contentWindow, from = origin) =>
  window.dispatchEvent(new MessageEvent('message', { source, origin: from, data }));
const candidate = () => localStorage.getItem('pop-destination');
beforeEach(() => {
  window.happyDOM.settings.navigation.disableChildFrameNavigation = true;
  localStorage.clear();
  vi.stubGlobal('chrome', {
    permissions: { contains: vi.fn(async () => true), request: vi.fn(async () => true), remove: vi.fn(async () => true) },
    scripting: { getRegisteredContentScripts: vi.fn(async () => []), registerContentScripts: vi.fn(async () => {}) },
  });
});

it('saves on first setup, then goes straight to the Pop frame; edits can be cancelled and forgotten', async () => {
  await boot();
  expect(el('view').hasAttribute('src')).toBe(false);
  save(chat);
  await vi.waitFor(() => expect(el('conversation').hidden).toBe(false));
  const onlyHost = ['https://pop.example/*'];
  expect(chrome.permissions.request).toHaveBeenCalledWith({ origins: onlyHost });
  expect(chrome.scripting.registerContentScripts.mock.calls[0][0][0].matches).toEqual(onlyHost);
  expect(el('view').src).toBe(origin + '/');
  expect(candidate()).toBe(chat);
  expect(el('open').href).toBe(chat);
  expect(el('open').getAttribute('rel')).toBe('noopener noreferrer');
  await boot();
  expect(document.querySelector('main').hidden).toBe(true);
  expect(chrome.permissions.request).toHaveBeenCalledTimes(1);
  el('change').click(); save('https://pop.example/?token=secret');
  expect(candidate()).toBe(chat);
  expect(el('status').textContent).not.toContain('secret');
  el('cancel').click();
  await vi.waitFor(() => expect(el('conversation').hidden).toBe(false));
  el('change').click(); el('forget').click();
  expect(chrome.permissions.remove).toHaveBeenCalledWith({ origins: onlyHost });
  expect(candidate()).toBeNull(); expect(el('view').hasAttribute('src')).toBe(false);
});

it('migrates old addresses without a gesture: home immediately, optional inline enable, no launcher', async () => {
  chrome.permissions.contains.mockResolvedValue(false);
  localStorage.setItem('pop-destination', chat);
  await boot();
  expect(el('view').src).toBe(origin + '/'); expect(el('enable').hidden).toBe(false);
  expect(candidate()).toBe(chat);
  expect(chrome.permissions.request).not.toHaveBeenCalled();
  expect(chrome.scripting.registerContentScripts).not.toHaveBeenCalled();
  el('enable').click();
  await vi.waitFor(() => expect(el('enable').hidden).toBe(true));
  expect(candidate()).toBe(chat);
});

it('clears an invalid saved address without connecting or requesting permission', async () => {
  localStorage.setItem('pop-destination', 'https://pop.example/?token=secret');
  await boot();
  expect(candidate()).toBeNull(); expect(el('view').hasAttribute('src')).toBe(false);
  expect(chrome.permissions.contains).not.toHaveBeenCalled();
});

it('accepts only canonical routes from the configured origin (including port) AND current frame', async () => {
  localStorage.setItem('pop-destination', chat);
  await boot();
  const message = { type: 'pop-sidebar:chat', path: new URL(next).pathname };
  send(message, window);
  send(message, el('view').contentWindow, 'https://pop.example');
  send({ ...message, path: 'https://other.invalid' });
  send({ ...message, path: message.path + '?secret' });
  expect(candidate()).toBe(chat);
  send(message); expect(candidate()).toBe(next);
  send({ type: 'pop-sidebar:missing', path: new URL(chat).pathname });
  expect(candidate()).toBe(next);
  send({ type: 'pop-sidebar:missing', path: message.path });
  expect(candidate()).toBe(origin + '/');
});

it('keeps the options closed and restores independent panel zoom', async () => {
  await boot(); expect(el('options').hasAttribute('open')).toBe(false);
  el('larger').click(); expect(el('actual').textContent).toBe('115%');
  await boot(); expect(el('view').style.getPropertyValue('--panel-scale')).toBe('1.15');
  el('actual').click(); expect(el('actual').textContent).toBe('100%');
});

it('sends titles only to its saved Pop origin and frame after opt-in, and stops on disable', async () => {
  localStorage.setItem('pop-destination', chat);
  chrome.extension = { inIncognitoContext: false };
  chrome.windows = { getCurrent: vi.fn(async () => ({ id: 8, type: 'normal', incognito: false })) };
  chrome.tabs = { getCurrent: vi.fn(async () => undefined), query: vi.fn(async () => [
    { windowId: 8, index: 1, active: true, title: 'Two', url: 'secret-url' },
    { windowId: 8, index: 0, active: false, title: 'One' },
  ]) };
  await boot();
  const request = async (from = origin, source = el('view').contentWindow) => {
    const port = { postMessage: vi.fn(), close: vi.fn() };
    const event = new MessageEvent('message', { source, origin: from, data: { type: 'pop-sidebar:snapshot' } });
    Object.defineProperty(event, 'ports', { value: [port] });
    window.dispatchEvent(event);
    await new Promise(resolve => setTimeout(resolve, 0));
    return port.postMessage.mock.calls[0]?.[0];
  };
  expect(await request()).toEqual({ browser: 'unknown' });
  expect(chrome.tabs.query).not.toHaveBeenCalled();
  el('tabs').click();
  await vi.waitFor(() => expect(el('tabs').getAttribute('aria-pressed')).toBe('true'));
  expect(chrome.permissions.request).toHaveBeenCalledWith({ permissions: ['tabs'] });
  expect(await request('https://pop.example')).toBeUndefined();
  expect(await request(origin, window)).toBeUndefined();
  expect(chrome.tabs.query).not.toHaveBeenCalled();
  expect(await request()).toEqual({ browser: 'unknown', tabs: { titles: ['One', 'Two'], activeIndex: 1, omitted: 0 } });
  expect(chrome.tabs.query).toHaveBeenCalledWith({ windowId: 8, windowType: 'normal' });
  el('tabs').click();
  await vi.waitFor(() => expect(el('tabs').getAttribute('aria-pressed')).toBe('false'));
  expect(chrome.permissions.remove).toHaveBeenCalledWith({ permissions: ['tabs'] });
  expect(await request()).toEqual({ browser: 'unknown' });
});
