// @vitest-environment happy-dom
/* global document, localStorage, Event */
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

it('declares a local side panel with no site access, content scripts, or extension fetch access', () => {
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.permissions).toEqual(['sidePanel']);
  for (const field of ['host_permissions', 'optional_host_permissions', 'content_scripts', 'optional_permissions', 'externally_connectable', 'web_accessible_resources']) {
    expect(manifest).not.toHaveProperty(field);
  }
  expect(manifest.side_panel.default_path).toBe('panel.html');
  expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'none'");
  expect(manifest.content_security_policy.extension_pages).toContain("frame-src https:");
});

const el = (id) => document.getElementById(id);
const boot = async () => {
  vi.resetModules();
  document.body.innerHTML = panelHtml.split('<body>')[1].split('</body>')[0];
  await import('./extension/panel.mjs');
};
const save = (value) => {
  el('address').value = value;
  el('setup').dispatchEvent(new Event('submit', { cancelable: true }));
};

beforeEach(() => localStorage.clear());

it('saves only a valid destination, reopens, cancels edits, and forgets without navigating', async () => {
  await boot();
  expect(el('open').hasAttribute('href')).toBe(false);
  save(chat);
  expect(el('open').getAttribute('href')).toBe(chat);
  expect(el('open').getAttribute('target')).toBe('_blank');
  expect(el('open').getAttribute('rel')).toBe('noopener noreferrer');
  expect(el('status').textContent).toMatch(/not checked/);
  await boot();
  expect(el('saved').hidden).toBe(false);
  el('change').click();
  save('https://pop.example/?token=secret');
  expect(el('open').hasAttribute('href')).toBe(false);
  expect(el('status').textContent).not.toMatch(/secret/);
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem('pop-destination')).toBe(chat);
  el('cancel').click();
  expect(el('open').getAttribute('href')).toBe(chat);
  el('forget').click();
  expect(localStorage.length).toBe(0);
  expect(el('open').hasAttribute('href')).toBe(false);
  expect(el('address').value).toBe('');
  await boot();
  expect(el('setup').hidden).toBe(false);
});

it('does not use an invalid previously stored destination', async () => {
  localStorage.setItem('pop-destination', 'https://pop.example/?token=secret');
  await boot();
  expect(localStorage.length).toBe(0);
  expect(el('open').hasAttribute('href')).toBe(false);
  expect(el('address').value).toBe('');
});

it('loads the configured chat only on request and removes it on back', async () => {
  await boot(); save(chat); expect(el('view').hasAttribute('src')).toBe(false);
  el('chat').click(); expect(el('view').getAttribute('src')).toBe(chat);
  el('back').click(); expect(el('view').hasAttribute('src')).toBe(false);
});
