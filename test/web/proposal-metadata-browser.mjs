import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startApp } from './browser-server.mjs';

const account = '0x1111111111111111111111111111111111111111';
const beneficiary = '0x2222222222222222222222222222222222222222';
const post = '11111111-1111-4111-8111-111111111111';
const missing = '22222222-2222-4222-8222-222222222222';
const publicOrigin = 'https://preview.invalid';
const blockHash = '0x' + 'ab'.repeat(32);
const server = await startApp();
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--disable-background-networking'] });
const rejectedLinks = [
  `${origin}/#/forum/post/${missing}`,
  `${publicOrigin}/#/forum/post/${missing}`,
  'http://127.9.8.7/source',
  'http://localhost./source',
  'http://[::1]/source',
  'http://10.0.0.1/source',
  'http://172.16.0.1/source',
  'http://172.31.0.1/source',
  'http://192.168.0.1/source',
];

async function mockApi(page, configuredOrigin) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice(5);
    let data = {};
    if (path === 'networks') data = {
      selected: 'deployment', networks: [{ id: 'deployment', label: 'Local fork', enabled: true }],
      publicOrigin: configuredOrigin,
    };
    else if (path === 'signing-binding') data = { allowed: true, chainId: 31337, checkpoint: { blockNumber: 1, blockHash } };
    else if (path === 'auth/session') data = { account };
    else if (path === 'proposal-config') data = { creationStatus: 'ready', stableAvailable: false, token: { symbol: 'HNY', decimals: 18 } };
    else if (path === 'preview/proposal-create') data = { step: 'refused', message: 'Synthetic preview ends here.' };
    else if (path.startsWith('proposals/')) {
      const id = Number(path.split('/')[1]);
      data = {
        creationOnly: true,
        metadata: {
          title: `Synthetic proposal ${id}`, createdAt: '1700000000',
          link: id === 1 ? 'https://example.org/proposal-1' : id === 2 ? `${origin}/#/forum/post/${post}` : rejectedLinks[id - 3],
        },
        data: { status: 'Active', submitter: account, beneficiary: id === 2 ? beneficiary : account, requestedAmount: '1', stakedTokens: '0' },
        tokens: { requested: { address: account, symbol: 'HNY', decimals: 18 }, support: { address: account, symbol: 'HNY', decimals: 18 } },
      };
    } else if (path === 'forum') data = {
      rows: url.searchParams.get('post') === post
        ? [{ id: post, title: 'Synthetic proposal 2', author: account, createdAt: 1700000000000, body: 'Synthetic description.', replies: [] }]
        : [],
    };
    else if (path === 'proposals' || path === 'decisions') data = { rows: [], hasNext: false };
    await route.fulfill({ json: data });
  });
}

try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await mockApi(page, publicOrigin);
    await page.goto(`${origin}/#/proposal/3`);
    await page.getByRole('heading', { name: 'Synthetic proposal 3' }).waitFor();
    assert.equal(await page.getByRole('link', { name: /Proposal source/ }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.HONEY_SCREENSHOT_DIR) {
      await page.screenshot({ path: join(process.env.HONEY_SCREENSHOT_DIR, `proposal-loopback-${width}.png`), fullPage: true });
    }
    if (width === 1280) {
      for (const [index, link] of rejectedLinks.slice(1).entries()) {
        const id = index + 4;
        await page.evaluate(id => { location.hash = `#/proposal/${id}`; }, id);
        await page.getByRole('heading', { name: `Synthetic proposal ${id}` }).waitFor();
        assert.equal(await page.getByRole('link', { name: /Proposal source/ }).count(), 0, link);
      }
    }
    await page.evaluate(() => { location.hash = '#/proposal/2'; });
    await page.getByText('Synthetic description.', { exact: true }).waitFor();
    assert.equal(await page.locator('#main time').getAttribute('datetime'), '2023-11-14T22:13:20.000Z');
    assert.equal(await page.getByRole('link', { name: /Proposal source/ }).count(), 0);
    await page.locator('.proposal-terms').getByText('#2 · Funding', { exact: true }).waitFor();
    await page.locator('.proposal-terms').getByText('Beneficiary', { exact: true }).waitFor();
    await page.evaluate(() => { location.hash = '#/proposal/1'; });
    await page.getByRole('heading', { name: 'Synthetic proposal 1' }).waitFor();
    const externalSource = page.getByRole('link', { name: 'Proposal source ↗', exact: true });
    assert.equal(await externalSource.getAttribute('href'), 'https://example.org/proposal-1');
    assert.equal(await externalSource.getAttribute('target'), '_blank');
    await page.close();
  }

  for (const configuredOrigin of [publicOrigin, undefined]) {
    const page = await browser.newPage();
    await page.addInitScript(({ account, blockHash }) => {
      window.ethereum = {
        async request({ method }) {
          if (method === 'eth_accounts') return [account];
          if (method === 'eth_chainId') return '0x7a69';
          if (method === 'eth_getBlockByNumber') return { hash: blockHash };
          throw Error('Unexpected wallet request: ' + method);
        },
      };
    }, { account, blockHash });
    await mockApi(page, configuredOrigin);
    await page.goto(`${origin}/#/proposal/new?post=${post}`);
    const expectedLink = `${configuredOrigin ?? origin}/#/forum/post/${post}`;
    await page.waitForFunction(link => document.querySelector('#new-proposal [name=link]')?.value === link, expectedLink);
    const preview = page.waitForRequest(request => request.url().endsWith('/api/preview/proposal-create'));
    await page.getByRole('button', { name: 'Create proposal' }).click();
    assert.equal((await preview).postDataJSON().link, expectedLink);
    await page.getByText('Synthetic preview ends here.').waitFor();
    await page.close();
  }
  console.log('PASS: proposal source filtering, in-app links, and proposal creation with and without a public origin');
} finally {
  await browser.close();
  server.close();
}
