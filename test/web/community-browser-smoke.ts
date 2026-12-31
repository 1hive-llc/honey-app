import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';
import { webServer, listen, type Runner } from '../../src/web/server.js';
import { checkpoint, syntheticDeployment } from './approved-fixture.js';
import { scratchRoot } from './scratch.js';

const chromiumPath = process.env.CHROMIUM_PATH;
if (!chromiumPath) throw Error('Set CHROMIUM_PATH to the Chromium executable.');

const dir = mkdtempSync(join(scratchRoot(), 'community-browser-'));
const wallet = privateKeyToAccount(generatePrivateKey());
const run: Runner = async q => {
  if (q.op === 'identity') return { identity: { verified: true, applicationStatus: 'verified' } };
  return { rows: [], hasNext: false };
};
const fixture = syntheticDeployment(undefined, run);
const binding = {
  ...fixture,
  verifiedBinding: {
    ...fixture.verifiedBinding,
    deployment: { ...fixture.verifiedBinding.deployment, label: 'production' as const },
  },
};
const standing = { attested: () => true, standing: () => 'good' as const };
const server = webServer(binding.profile, run, 'profile', 20000, binding, { dataDir: dir, standing });
let browser;

try {
  const base = await listen(server, 0);
  browser = await chromium.launch({ executablePath: chromiumPath, args: ['--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const walletRequests: string[] = [];
  await context.exposeBinding('fixtureWallet', async (_source, method: string, params: Hex[]) => {
    walletRequests.push(method);
    if (method === 'eth_chainId') return '0x64';
    if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [wallet.address];
    if (method === 'eth_getBlockByNumber') return { hash: checkpoint.blockHash };
    if (method === 'personal_sign') return wallet.signMessage({ message: { raw: params[0]! } });
    throw Error('Unexpected wallet request ' + method);
  });
  await context.addInitScript(`window.ethereum = {request: ({method, params = []}) => window.fixtureWallet(method, params), on() {}};`);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base + '/#/forum');
  await page.getByRole('heading', { name: 'No posts yet' }).waitFor();
  await page.locator('#wallet-connect').click();
  await page.locator('#wallet-account[aria-label$=", signed in"]').waitFor();
  assert.equal(walletRequests.filter(method => method === 'personal_sign').length, 1);

  await page.goto(base + '/#/new-post');
  await page.getByText('On-chain wallet actions are unavailable for this deployment.').waitFor();
  assert.equal(await page.getByRole('link', { name: 'Funding proposal' }).count(), 0);
  await page.getByRole('link', { name: 'General discussion' }).click();
  await page.locator('#forum-new [name=title]').fill('A first discussion');
  await page.locator('#forum-new [name=body]').fill('Hello from the community.');
  await page.locator('#forum-new button').click();
  await page.getByRole('heading', { name: 'A first discussion' }).waitFor();
  await page.locator('#forum-reply textarea').fill('A synthetic reply.');
  await page.locator('#forum-reply button[type=submit]').click();
  await page.getByText('A synthetic reply.', { exact: true }).waitFor();

  await page.goto(base + '/#/wiki/new');
  await page.locator('#page-new [name=slug]').fill('community-guide');
  await page.locator('#page-new [name=title]').fill('Community guide');
  await page.locator('#page-new [name=text]').fill('## Notes\n\nA community example.');
  await page.locator('#page-new button[type=submit], #page-new button:not([type])').click();
  await page.getByRole('heading', { name: 'Community guide', exact: true }).first().waitFor();
  await page.getByText('A community example.', { exact: true }).waitFor();
  assert.equal(walletRequests.filter(method => method === 'personal_sign').length, 1);
  assert.equal(walletRequests.some(method => method === 'eth_sendTransaction' || method === 'wallet_sendCalls'), false);
} finally {
  await browser?.close();
  await new Promise<void>(done => server.close(() => done()));
  rmSync(dir, { recursive: true, force: true });
}
