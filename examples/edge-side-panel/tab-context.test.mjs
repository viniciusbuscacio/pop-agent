/* global chrome */
import { afterEach, expect, it, vi } from 'vitest';
import { sidebarBrowser, snapshot } from './extension/tab-context.mjs';
import { isSidebarContext } from '@pop-agent/shared';

afterEach(() => vi.unstubAllGlobals());
it.each([
  [['Chromium', 'Microsoft Edge', 'Google Chrome'], 'edge'],
  [['Chromium', 'Not_A Brand', 'Google Chrome'], 'chrome'],
  [['Other Browser', 'Chromium'], 'chromium'], [[], 'unknown'],
])('identifies %j without guessing from Chromium UA tokens', (names, expected) => {
  expect(sidebarBrowser(names.map(brand => ({ brand })))).toBe(expected);
});
function browser() {
  vi.stubGlobal('chrome', {
    extension: { inIncognitoContext: false },
    windows: { getCurrent: vi.fn(async () => ({ id: 42, type: 'normal', incognito: false })) },
    tabs: { getCurrent: vi.fn(async () => undefined), query: vi.fn(async () => []) },
    permissions: { contains: vi.fn(async () => true) },
  });
}
it('bounds the snapshot, preserves the active tab past the cutoff, and never copies other fields', async () => {
  browser();
  chrome.tabs.query.mockResolvedValue(Array.from({ length: 518 }, (_, index) => ({ windowId: 42, index, title: 'x'.repeat(180) + index,
    url: 'private', favIconUrl: 'icon', active: index === 516 })).concat([{ windowId: 5, title: 'other window' }, { windowId: 42, incognito: true, title: 'private window' }]));
  const value = await snapshot(() => true);
  expect(isSidebarContext(value)).toBe(true);
  expect(value.tabs).toMatchObject({ activeIndex: 511, omitted: 6 });
  expect(value.tabs.titles).toHaveLength(512);
  expect(value.tabs.titles.every(t => t === 'x'.repeat(160))).toBe(true);
  expect(JSON.stringify(value)).not.toMatch(/private|icon|window/);
});
it('does not query if permission is missing or the extension runs in a tab, incognito, or popup window', async () => {
  browser();
  chrome.permissions.contains.mockResolvedValue(false);
  expect(await snapshot(() => true)).not.toHaveProperty('tabs');
  chrome.extension.inIncognitoContext = true;
  expect(await snapshot(() => true)).toBeUndefined();
  chrome.extension.inIncognitoContext = false;
  chrome.tabs.getCurrent.mockResolvedValueOnce({ id: 1 });
  expect(await snapshot(() => true)).toBeUndefined();
  chrome.windows.getCurrent.mockResolvedValueOnce({ id: 1, type: 'popup' });
  expect(await snapshot(() => true)).toBeUndefined();
  expect(chrome.tabs.query).not.toHaveBeenCalled();
});
