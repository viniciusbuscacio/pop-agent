// Browser contract check: actual MV3 registration, isolated frame, permission
// scope, same-origin request and SPA history. No live Pop account or Edge profile.
/* global window, localStorage */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('extension/', import.meta.url));
const origin = 'https://pop-sidebar.invalid:8787';
const first = '/chat/chat-11111111111';
const second = '/chat/chat-22222222222';
// Pre-grant only the fixture origin in a disposable copy: headless Chromium
// cannot click the native optional-permission prompt.
const extension = await mkdtemp(join(tmpdir(), 'pop-sidebar-extension-'));
await cp(source, extension, { recursive: true });
const manifestPath = join(extension, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
manifest.host_permissions = ['https://pop-sidebar.invalid/*'];
await writeFile(manifestPath, JSON.stringify(manifest));
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  serviceWorkers: 'allow',
});
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const panelUrl = new URL('panel.html', worker.url()).href;
  let active = [first, second];
  let apiStatus = 200;
  let reads = 0;
  let signedIn = true;
  await context.route(`${origin}/**`, async route => {
    if (route.request().url() === `${origin}/v1/chats?archived=false`) {
      assert.equal(route.request().headers().authorization, 'Bearer fixture-session');
      reads++;
      if (apiStatus === 0) return route.abort('internetdisconnected');
      return route.fulfill({ status: apiStatus, json: { chats: active.map(path => ({ id: path.slice(6), archived: false })) } });
    }
    return route.fulfill({ contentType: 'text/html', body: `<button id="switch">Switch chat</button><script>
      if (${signedIn}) localStorage.setItem('pop-agent.token', 'fixture-session');
      else {
        localStorage.removeItem('pop-agent.token');
        history.replaceState(null, '', '/login');
      }
      document.querySelector('#switch').onclick = () => history.pushState(null, '', '${second}');
    </script>` });
  });
  let page = await context.newPage();
  const stored = () => page.evaluate(() => localStorage.getItem('pop-destination'));
  const waitPath = async path => {
    if (!page.frames().some(f => f.url() === origin + path)) {
      await page.waitForEvent('framenavigated', { predicate: f => f.url() === origin + path, timeout: 10000 });
    }
  };
  const reopen = async () => { await page.close(); page = await context.newPage(); await page.goto(panelUrl); };
  await page.goto(panelUrl);
  await page.locator('#address').fill(origin + first);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await waitPath(first);
  await page.frameLocator('#view').locator('#switch').click();
  await page.waitForFunction(url => localStorage.getItem('pop-destination') === url, origin + second);
  await reopen();
  await waitPath(second);
  assert.equal(await page.locator('main').isVisible(), false);

  for (const status of [401, 503, 0]) {
    apiStatus = status;
    const endpoint = `${origin}/v1/chats?archived=false`;
    const probe = context.waitForEvent(status ? 'response' : 'requestfailed', { predicate: event => event.url() === endpoint });
    await reopen();
    await probe;
    await waitPath('/');
    assert.equal(await stored(), origin + second);
  }
  apiStatus = 200; signedIn = false;
  await reopen();
  await waitPath('/login');
  assert.equal(await stored(), origin + second);
  signedIn = true;
  await page.frame({ url: origin + '/login' }).evaluate(() => {
    localStorage.setItem('pop-agent.token', 'fixture-session');
    window.history.pushState(null, '', '/');
  });
  await waitPath(second);

  active = [first];
  await reopen();
  await page.waitForFunction(url => localStorage.getItem('pop-destination') === url, origin + '/');
  await waitPath('/');
  // An ordinary tab on the granted host must never participate.
  const count = reads;
  const tab = await context.newPage(); await tab.goto(origin + first);
  await tab.locator('#switch').click();
  assert.equal(await stored(), origin + '/'); assert.equal(reads, count);
  console.log('MV3 sidebar: save/switch/reopen, login recovery, 401/503/offline, absent chat and unrelated tab passed.');
} finally { await context.close(); await rm(extension, { recursive: true, force: true }); }
