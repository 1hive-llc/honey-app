import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

assert.ok(process.env.CHROMIUM_PATH, 'Set CHROMIUM_PATH to the Chromium executable.');
const server = spawn(process.execPath, ['bin/honey-web.mjs', '--port', '0']);
const stopped = once(server, 'exit');
let browser;
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('App startup timed out')), 15000);
    server.stdout.on('data', data => {
      const url = String(data).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (url) { clearTimeout(timer); resolve(url); }
    });
    server.stderr.pipe(process.stderr);
    server.once('exit', code => { clearTimeout(timer); reject(Error(`App exited with status ${code}`)); });
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--disable-background-networking'] });
  const output = process.env.HONEY_SCREENSHOT_DIR;
  if (output) await mkdir(output, { recursive: true });
  const routes = [
    ['feed', '#/forum', '.forum-row', 'Start here: how the forum, wiki and proposals fit together'],
    ['post', '#/forum/post/pollinator', '.forum-opener h1', 'Q1 pollinator grants: draft budget and reviewer list'],
    ['disputes', '#/disputes', '#main', 'Should “Orchard maintenance grant” stand?'],
    ['wiki', '#/wiki', '.article h1', 'Common pool'],
    ['proposal', '#/proposal/21', '.forum-opener h1', 'Orchard maintenance grant'],
  ];
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    const external = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === base) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    for (const [name, hash, selector, copy] of routes) {
      await page.goto(base + '/' + hash);
      await page.locator(selector).filter({ hasText: copy }).first().waitFor({ timeout: 10000 });
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
      if (name === 'feed' || name === 'disputes') await assertRecentRows(page);
      if (name === 'feed') {
        const decision = page.locator('.forum-row').filter({ has: page.locator('a[href="#/decisions/0"]') });
        assert.equal(await decision.locator('.forum-row-time').textContent(), '18 hours ago');
      }
      if (output) await page.screenshot({ path: join(output, `${name}-${width}.png`), fullPage: true });
    }
    await page.goto(base + '/#/forum?page=2');
    await page.getByRole('navigation', { name: 'Feed pages' }).getByRole('link', { name: 'Previous' }).waitFor();
    await assertRecentRows(page);
    assert.equal(await page.locator('#wallet-connect').isVisible(), false);
    for (const [path, method] of [['signing-binding', 'GET'], ['signing-check', 'POST'], ['write/post', 'POST']]) {
      const response = await page.request.fetch(base + '/api/' + path, {
        method, headers: { 'x-honey-read': '1', origin: base }, ...(method === 'POST' && { data: {} }),
      });
      assert.equal(response.status(), 403, path);
      assert.match((await response.json()).error.message, /configured and verified deployment/);
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    await page.close();
  }
} finally {
  await browser?.close();
  server.kill();
  await stopped;
}

async function assertRecentRows(page) {
  const ages = page.locator('.forum-row-time');
  await ages.first().waitFor();
  for (const age of await ages.allTextContents()) {
    if (age === 'Just now') continue;
    const parsed = /^(\d+) (minute|hour|day)s? ago$/.exec(age);
    assert.ok(parsed, `Expected a relative age, received "${age}"`);
    const minutes = Number(parsed[1]) * { minute: 1, hour: 60, day: 1440 }[parsed[2]];
    assert.ok(minutes <= 365 * 1440, `Feed item is older than a year: ${age}`);
  }
}
