/** Optional, client-reported metadata for one side-panel send; never authority. */
export interface SidebarContextDTO {
  browser: 'edge' | 'chrome' | 'chromium' | 'unknown';
  tabs?: { titles: string[]; activeIndex: number; omitted: number };
}
export const MAX_SIDEBAR_TABS = 512;
export const MAX_SIDEBAR_TITLE = 160;

/** Fail closed on unknown fields, including accidentally forwarded chrome.tabs.Tab objects. */
export function isSidebarContext(value: unknown): value is SidebarContextDTO {
  if (!value || typeof value !== 'object' || !('browser' in value)
    || !['edge', 'chrome', 'chromium', 'unknown'].some(name => name === value.browser)
    || Object.keys(value).some(key => key !== 'browser' && key !== 'tabs')) return false;
  if (!('tabs' in value)) return true;
  const tabs = value.tabs;
  return !!tabs && typeof tabs === 'object' && Object.keys(tabs).length === 3
    && 'titles' in tabs && Array.isArray(tabs.titles) && tabs.titles.length > 0 && tabs.titles.length <= MAX_SIDEBAR_TABS
    && tabs.titles.every(title => typeof title === 'string' && title.length <= MAX_SIDEBAR_TITLE)
    && 'activeIndex' in tabs && typeof tabs.activeIndex === 'number' && Number.isInteger(tabs.activeIndex)
    && tabs.activeIndex >= 0 && tabs.activeIndex < tabs.titles.length
    && 'omitted' in tabs && typeof tabs.omitted === 'number' && Number.isSafeInteger(tabs.omitted) && tabs.omitted >= 0;
}
