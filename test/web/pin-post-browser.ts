import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { ContentStore } from '../../src/web/content-store.js';
import { webServer } from '../../src/web/server.js';
import { Sessions } from '../../src/web/sessions.js';
import { checkpoint, fixtureAddress, syntheticAddresses, syntheticDeployment } from './approved-fixture.js';
import { profile } from './fixture.js';
import { fixtureOrigin, inProcessRequest } from './in-process-http.js';
import { scratchRoot } from './scratch.js';

const account = fixtureAddress(42);
const id = '00000001-0000-4000-8000-000000000000';
const title = 'Plan the community garden';
const directory = mkdtempSync(join(scratchRoot(), 'honey-pin-browser-'));
const screenshots = process.env.HONEY_SCREENSHOT_DIR;
// Only redirect TMPDIR into the repo scratch dir when Chromium's SingletonSocket fits under Linux's 108-byte limit.
if (join(scratchRoot(), 'org.chromium.Chromium.XXXXXX', 'SingletonSocket').length < 108) process.env.TMPDIR = scratchRoot();
process.env.HONEY_APP_MODERATORS = account;
let browser;
try {
  const store = new ContentStore(join(directory, 'chain-100-' + syntheticAddresses.registry.toLowerCase()), 'empty');
  store.state.profiles[account] = { displayName: 'Avery', bio: 'I help look after the community garden.' };
  const post = {
    id, title, body: 'Let’s choose a date to prepare the beds and share the tools we can bring.',
    author: account, kind: 'self' as const, createdAt: Date.now() - 3_600_000,
    votes: 0, voted: false, replies: [], revisions: [{ hash: 'synthetic', when: 'Earlier' }],
  };
  store.state.social.posts.push(post, {
    ...post, id: '00000002-0000-4000-8000-000000000000', createdAt: Date.now(),
    title: 'A new seed swap', body: 'Bring spare seeds to share with neighbours.',
  });
  store.save();
  const deployment = syntheticDeployment(undefined, async query => query.op === 'identity'
    ? { identity: { account: query.account, applicationStatus: 'verified', verified: true } }
    : { rows: [] });
  deployment.verifiedBinding.deployment.label = 'production';
  const server = webServer(profile, deployment.run, 'fixture', 20000, deployment, {
    dataDir: directory, standing: { attested: () => true, standing: () => 'good' },
  });
  // Restore a synthetic signed-in session without wallet signatures or a listening server.
  Sessions.prototype.account = cookie => cookie === 'fixture-session' ? account : undefined;
  const executablePath = process.env.CHROMIUM_PATH;
  browser = await chromium.launch({ ...(executablePath && { executablePath }), args: ['--disable-background-networking'] });
  for (const width of [1280, 390]) {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
      await page.addInitScript(({ account, hash, theme }) => {
        localStorage.setItem('honey-theme', theme);
        Object.assign(window, { ethereum: {
          on() {},
          async request({ method }: { method: string }) {
            if (method === 'eth_accounts') return [account];
            if (method === 'eth_chainId') return '0x64';
            if (method === 'eth_getBlockByNumber') return { hash };
            throw new Error('Unexpected fixture wallet method: ' + method);
          },
        } });
      }, { account, hash: checkpoint.blockHash, theme });
      await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== fixtureOrigin) return route.abort();
        const headers = { ...await request.allHeaders(), cookie: 'fixture-session' };
        const reply = await inProcessRequest(server, url.pathname + url.search, request.method(), headers, request.postDataBuffer() ?? undefined);
        await route.fulfill({
          status: reply.status, body: reply.body,
          headers: Object.fromEntries(Object.entries(reply.headers).map(([name, value]) => [name, String(value)])),
        });
      });
      const shot = async (state: string) => {
        if (screenshots) await page.screenshot({ path: join(screenshots, `pin-${state}-${width}-${theme}.png`) });
      };
      const open = (route: string) => page.goto(fixtureOrigin + '/#/' + route);
      await open('forum/post/' + id);
      await page.getByRole('heading', { name: title }).waitFor();
      await page.locator('[data-pin-post]').waitFor({ state: 'attached' });
      await page.locator('summary[aria-label="More actions"]').click();
      const pin = page.getByRole('button', { name: 'Pin', exact: true });
      await pin.waitFor();
      await page.getByRole('button', { name: 'Hide', exact: true }).waitFor();
      await shot('post');
      await pin.click();
      await page.getByText('Pinned', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Unpin', exact: true }).waitFor();

      await open('forum');
      const top = page.locator('.forum-row').first();
      await top.getByRole('heading', { name: title }).waitFor();
      await top.getByText('Pinned', { exact: true }).waitFor();
      await shot('list');

      await open('u/' + account);
      await page.getByText('Link an agent', { exact: true }).click();
      const scope = page.getByRole('checkbox', { name: 'Pin posts (maintainers only)' });
      await scope.waitFor();
      await page.locator('#agent-link-form').evaluate(form => form.scrollIntoView({ block: 'center' }));
      await shot('link');

      await open('forum/post/' + id);
      await page.getByText('Pinned', { exact: true }).waitFor();
      await page.locator('summary[aria-label="More actions"]').click();
      await page.getByRole('button', { name: 'Unpin', exact: true }).click();
      await page.getByRole('button', { name: 'Pin', exact: true }).waitFor();
      assert.equal(await page.getByText('Pinned', { exact: true }).count(), 0);

      process.env.HONEY_APP_MODERATORS = '';
      await open('u/' + account);
      await page.getByText('Link an agent', { exact: true }).click();
      await page.getByRole('checkbox', { name: 'Post', exact: true }).waitFor();
      assert.equal(await scope.count(), 0);
      await open('forum/post/' + id);
      await page.getByRole('heading', { name: title }).waitFor();
      assert.equal(await page.locator('[data-pin-post]').count(), 0);
      process.env.HONEY_APP_MODERATORS = account;
      await page.close();
    }
  }
  console.log('PASS: pin, pinned-first list, scope and unpin at 1280 and 390 in light and dark themes.');
} finally {
  await browser?.close();
  rmSync(directory, { recursive: true, force: true });
}
