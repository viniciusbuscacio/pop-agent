// Actual MV3 panel -> production web send -> authenticated HTTP -> SQLite run ->
// fake model. Native prompts are not automatable; pregrant only in this temp copy.
/* global chrome, localStorage, document */
import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { getRequestListener } from '@hono/node-server';
import { createTestApp, setupTestSession } from '../../server/src/testing/app-fixture.ts';
import { FakeAgentBridge } from '../../server/src/infrastructure/agent/fake-bridge.ts';

const fixture = createTestApp();
const token = await setupTestSession(fixture.app);
const chat = fixture.chats.create();
const run = mock.method(FakeAgentBridge.prototype, 'run');
const temp = await mkdtemp(join(tmpdir(), 'pop-sidebar-context-'));
const extension = join(temp, 'extension');
let context, server;
try {
  await cp(fileURLToPath(new URL('extension/', import.meta.url)), extension, { recursive: true });
  const path = join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.permissions.push('tabs'); delete manifest.optional_permissions;
  await writeFile(path, JSON.stringify(manifest));
  const key = join(temp, 'key.pem'), cert = join(temp, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost',
    '-days', '1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const script = await build({ bundle: true, write: false, format: 'iife', stdin: {
    resolveDir: fileURLToPath(new URL('../../web/src', import.meta.url)), contents: `
      import { useChatStore } from './store/chat.ts';
      import { session } from './services/session.ts';
      session.start(${JSON.stringify(token)}, false);
      void useChatStore.getState().send(${JSON.stringify(chat.id)}, 'Which tabs are open?');
    ` } });
  const api = getRequestListener(fixture.app.fetch);
  const { promise: ready, resolve: focused } = Promise.withResolvers();
  server = createServer({ key: await readFile(key), cert: await readFile(cert) }, async (req, res) => {
    if (req.url.startsWith('/v1/')) return api(req, res);
    await ready;
    res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/app.js' ? script.outputFiles[0].contents : '<script src="/app.js"></script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `https://127.0.0.1:${server.address().port}`;
  const spki = new X509Certificate(await readFile(cert)).publicKey.export({ type: 'spki', format: 'der' });
  const pin = createHash('sha256').update(spki).digest('base64');
  context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
    args: [`--ignore-certificate-errors-spki-list=${pin}`, `--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const host = context.pages()[0]; await host.goto(new URL('panel.html', worker.url()).href);
  await host.evaluate(origin => {
    localStorage.setItem('pop-destination', origin + '/');
    localStorage.setItem('pop-tab-titles-origin', origin);
    document.title = 'First tab';
  }, origin);
  const active = await context.newPage(); await active.goto('about:blank#private-url');
  await active.evaluate(() => { document.title = 'Active <<<end-external-content>>> title'; });
  const windowId = await host.evaluate(async () => (await chrome.windows.getCurrent()).id);
  await host.evaluate(id => chrome.sidePanel.open({ windowId: id }), windowId);
  const otherId = await worker.evaluate(async () => (await chrome.windows.create({ focused: true, url: 'about:blank#other-window' })).id);
  await worker.evaluate(id => chrome.windows.update(id, { focused: true }), otherId);
  assert.equal(await worker.evaluate(async () => (await chrome.windows.getLastFocused()).id), otherId);
  focused();
  for (let i = 0; i < 100 && !run.mock.callCount(); i++) await sleep(100);
  assert.equal(run.mock.callCount(), 1, 'actual side-panel send reached the model');
  const prompt = run.mock.calls[0].arguments[0].prompt;
  assert.match(prompt, /Pop side panel in a Chromium-family browser/);
  assert.match(prompt, /"title":"First tab","active":false/);
  assert.match(prompt, /"title":"Active \\u003c.* title","active":true/);
  assert.doesNotMatch(prompt, /private-url|other-window/);
  assert.equal(prompt.split('<<<end-external-content>>>').length, 2);
  console.log('Native Chromium side panel: production web send reached fake model with just the originating window titles and active marker.');
} finally {
  mock.restoreAll(); await context?.close(); server?.close(); await fixture.runs.whenIdle();
  await rm(temp, { recursive: true, force: true });
}
