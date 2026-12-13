/* global document, localStorage, window, chrome */
import { snapshot, tabsPermission } from './tab-context.mjs';
import { popTarget } from './target.mjs';
import { enableFrame, revokeFrame, hostPattern } from './access.mjs';

const byId = (id) => document.getElementById(id);
const main = document.querySelector('main');
const view = byId('view');
const consentKey = 'pop-tab-titles-origin';
const key = 'pop-destination'; // Upgrade in place from the launcher; validate before use.
let destination = null;
let observing = false;
let generation = 0;

function read() {
  const saved = localStorage.getItem(key);
  const valid = popTarget(saved);
  if (saved !== null && !valid) localStorage.removeItem(key);
  return valid;
}

function edit(message) {
  generation++;
  observing = false;
  view.removeAttribute('src');
  byId('conversation').hidden = true;
  byId('open').removeAttribute('href');
  main.hidden = false;
  byId('address').value = destination ?? '';
  byId('forget').hidden = !destination;
  byId('status').textContent = message;
}

async function open(destinationUrl, ask = false) {
  const version = ++generation;
  const origin = new URL(destinationUrl).origin;
  // Start the permission request synchronously while Save/Enable has a gesture.
  const enabled = await enableFrame(destinationUrl, ask);
  if (generation !== version) return;
  observing = enabled;
  byId('origin').textContent = origin;
  byId('open').href = enabled ? destinationUrl : origin + '/';
  byId('enable').hidden = enabled;
  byId('notice').textContent = enabled ? '' : 'Opening Pop home. Site access is needed to resume chats.';
  main.hidden = true;
  byId('conversation').hidden = false;
  // Start at the real home, never at an unchecked/dead chat route. Pop handles
  // auth, offline and framing errors; missing permission is not missing data.
  view.src = origin + '/';
  void refreshTabs();
}

view.addEventListener('load', () => {
  if (!destination || !observing) return;
  const url = new URL(destination);
  view.contentWindow.postMessage({ type: 'pop-sidebar:start', path: url.pathname }, url.origin);
});

// A grant is extension-wide, but consent belongs to the exact Pop destination.
function authorized(origin) {
  const saved = read();
  return !!saved && new URL(saved).origin === origin && destination && new URL(destination).origin === origin;
}
async function refreshTabs() {
  let on = false;
  try { on = destination && localStorage.getItem(consentKey) === new URL(destination).origin && await chrome.permissions.contains(tabsPermission); }
  catch { /* Permission/storage unavailable. */ }
  byId('tabs').textContent = on ? 'Stop sharing tab titles' : 'Share tab titles with Pop';
  byId('tabs').setAttribute('aria-pressed', String(!!on));
}
byId('options').addEventListener('toggle', refreshTabs);
byId('tabs').onclick = async () => {
  if (!destination) return;
  const origin = new URL(destination).origin;
  try {
    if (byId('tabs').getAttribute('aria-pressed') === 'true') {
      localStorage.removeItem(consentKey);
      await chrome.permissions.remove(tabsPermission);
    } else if (await chrome.permissions.request(tabsPermission) && authorized(origin)) {
      localStorage.setItem(consentKey, origin);
    }
  } catch { byId('notice').textContent = 'Tab titles are unavailable. Review extension permissions.'; }
  await refreshTabs();
};
window.addEventListener('message', async ({ source, origin, data, ports }) => {
  if (data?.type !== 'pop-sidebar:snapshot' || source !== view.contentWindow || !ports[0]) return;
  const version = generation;
  const port = ports[0];
  try {
    if (!authorized(origin) || main.hidden === false) return;
    const consented = () => authorized(origin) && localStorage.getItem(consentKey) === origin;
    const context = await snapshot(consented);
    if (version === generation && authorized(origin)) {
      port.postMessage(context?.tabs && !consented() ? { browser: context.browser } : context);
    }
  } catch { port.postMessage(null); } finally { port.close(); }
});

window.addEventListener('message', ({ source, origin, data }) => {
  if (!observing || !destination || source !== view.contentWindow || origin !== new URL(destination).origin) return;
  if (!['pop-sidebar:chat', 'pop-sidebar:missing'].includes(data?.type) || typeof data.path !== 'string') return;
  if (!/^\/chat\/chat-[a-zA-Z0-9]{11}$/.test(data.path) || !popTarget(origin + data.path)) return;
  const target = origin + data.path;
  try {
    const saved = read();
    if (!saved || new URL(saved).origin !== origin) return; // Changed/forgotten in another window.
    if (data.type === 'pop-sidebar:missing' && (saved !== target || destination !== target)) return;
    const next = data.type === 'pop-sidebar:chat' ? target : origin + '/';
    localStorage.setItem(key, next);
    destination = next;
    byId('open').href = next;
  } catch { byId('notice').textContent = 'Could not remember this chat on this device.'; }
});

byId('setup').addEventListener('submit', (event) => {
  event.preventDefault();
  const next = popTarget(byId('address').value);
  if (!next) { byId('status').textContent = 'Use an HTTPS origin or /chat/chat-… address for your Pop server.'; return; }
  const previous = destination;
  try { localStorage.setItem(key, next); }
  catch { byId('status').textContent = 'Could not save this address on this device.'; return; }
  if (previous && new URL(previous).origin !== new URL(next).origin) revokeTitles();
  destination = next;
  void open(next, true);
  if (previous && hostPattern(previous) !== hostPattern(next)) void release(previous);
});

function revokeTitles() {
  if (localStorage.getItem(consentKey) !== null) {
    localStorage.removeItem(consentKey);
    void chrome.permissions.remove(tabsPermission).catch(() => {});
  }
}
async function release(previous) {
  try { await revokeFrame(previous); }
  catch { byId('status').textContent = byId('notice').textContent = 'Could not remove old site access. Review it in Edge extension settings.'; }
}
byId('change').onclick = () => { edit(''); byId('address').focus(); };
byId('enable').onclick = () => { if (destination) void open(destination, true); };
byId('cancel').onclick = () => destination ? void open(destination) : edit('Setup cancelled.');
byId('forget').onclick = () => {
  const previous = destination;
  try { localStorage.removeItem(key); } catch { byId('status').textContent = 'Could not forget this address.'; return; }
  revokeTitles();
  destination = null;
  edit('Address removed. This does not sign you out of Pop.');
  if (previous) void release(previous);
};

try { destination = read(); } catch { /* Setup can report any subsequent save failure. */ }
if (destination) await open(destination); else edit('Configure your Pop server to get started.');

const levels = [75, 85, 100, 115, 125, 150, 175, 200];
let zoom = 100;
try { const saved = Number(localStorage.getItem('pop-panel-zoom')); if (levels.includes(saved)) zoom = saved; } catch { /* volatile preference */ }
function applyZoom(value, save = true) {
  zoom = value;
  view.style.setProperty('--panel-scale', String(value / 100));
  view.style.setProperty('--panel-extent', `${10000 / value}%`);
  byId('actual').textContent = `${value}%`;
  byId('smaller').disabled = value === levels[0];
  byId('larger').disabled = value === levels.at(-1);
  if (save) try { localStorage.setItem('pop-panel-zoom', String(value)); } catch { /* volatile preference */ }
}
applyZoom(zoom, false);
byId('smaller').onclick = () => applyZoom(levels[Math.max(0, levels.indexOf(zoom) - 1)]);
byId('larger').onclick = () => applyZoom(levels[Math.min(levels.length - 1, levels.indexOf(zoom) + 1)]);
byId('actual').onclick = () => applyZoom(100);
