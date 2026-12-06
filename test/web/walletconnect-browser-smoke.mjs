import assert from 'node:assert/strict';
import { actor, other, withSyntheticBrowser } from './fixture-browser-helper.mjs';

const blockHash = '0x' + 'ab'.repeat(32);
const hashes = ['0x' + '11'.repeat(32), '0x' + '22'.repeat(32)];
const uri = 'wc:' + 'ab'.repeat(32) + '@2?relay-protocol=irn&symKey=' + 'cd'.repeat(32);
const projectId = 'fixture-project';
const publicOrigin = 'https://honey.example.test';
const token = { symbol: 'HNY', decimals: 18 };
const request = 'request/' + Buffer.from(JSON.stringify({
  v: 1, chainId: 100, account: actor, action: 'proposal.create',
  params: { title: 'Fixture proposal', link: 'https://example.test/topic', amount: '0', stable: false },
})).toString('base64url');

process.env.HONEY_WALLETCONNECT_PROJECT_ID = projectId;
await withSyntheticBrowser({}, async ({ page, open }) => {
  page.setDefaultTimeout(8_000);
  await page.setViewportSize({ width: 320, height: 640 });
  let providerLoads = 0, enabled = false, signedIn = false, signedAgreement = false;
  const receipts = [];
  await page.exposeFunction('mineSyntheticReceipt', hash => {
    if (hash === hashes[0]) signedAgreement = true;
  });
  await page.addInitScript(({ actor, blockHash, uri, hashes }) => {
    window.honeyFixture = { requests: [], disconnects: 0, sent: 0, receiptReads: 0 };
    const fixture = window.honeyFixture;
    window.ethereum = {
      async request({ method }) {
        if (method === 'eth_accounts') return [];
        throw Error('Unexpected browser wallet method ' + method);
      },
    };
    fixture.createProvider = (projectId, origin, chainId) => {
      fixture.config = { projectId, origin, chainId };
      const events = new EventTarget();
      const raw = {
        chainId: 10200,
        connect: () => new Promise(resolve => {
          fixture.approve = () => {
            raw.session = {
              topic: 'synthetic', expiry: Date.now() / 1000 + 60,
              namespaces: { eip155: {
                accounts: ['eip155:10200:' + actor, 'eip155:100:' + actor],
                methods: ['eth_sendTransaction', 'personal_sign', 'wallet_switchEthereumChain'],
              } },
            };
            resolve();
          };
          fixture.emitUri(uri);
        }),
        disconnect: async () => { fixture.disconnects++; raw.session = undefined; },
        request: async ({ method, params }) => {
          fixture.requests.push({ method, params });
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [actor];
          if (method === 'eth_chainId') return raw.chainId;
          if (method === 'wallet_switchEthereumChain') {
            raw.chainId = Number(params[0].chainId);
            fixture.emitChain(params[0].chainId);
            return null;
          }
          if (method === 'eth_getBlockByNumber') return { hash: blockHash };
          if (method === 'personal_sign') return 'synthetic signature';
          if (method === 'eth_sendTransaction') {
            if (fixture.hold) return new Promise(() => {});
            return hashes[fixture.sent++];
          }
          if (method === 'eth_getTransactionReceipt') {
            fixture.receiptReads++;
            await window.mineSyntheticReceipt(params[0]);
            return { transactionHash: params[0], blockNumber: '0x2', status: '0x1' };
          }
          throw Error('Unexpected wallet method ' + method);
        },
      };
      // Adapt EventTarget to the EthereumProvider argument-based event interface.
      const listeners = new Map();
      raw.on = (name, fn) => {
        const listener = event => fn(event.detail);
        listeners.set(fn, listener);
        events.addEventListener(name, listener);
      };
      raw.removeListener = (name, fn) => {
        events.removeEventListener(name, listeners.get(fn));
        listeners.delete(fn);
      };
      fixture.emitUri = value => events.dispatchEvent(new CustomEvent('display_uri', { detail: value }));
      fixture.emitChain = value => events.dispatchEvent(new CustomEvent('chainChanged', { detail: value }));
      fixture.drop = () => {
        raw.session = undefined;
        events.dispatchEvent(new Event('disconnect'));
      };
      return raw;
    };
  }, { actor, blockHash, uri, hashes });

  await page.route('**/walletconnect-provider.js', async route => {
    providerLoads++;
    const upstream = await route.fetch();
    assert.equal(upstream.status(), 200);
    const source = await upstream.text();
    assert.match(source, / as createWalletConnectProvider\b/);
    await route.fulfill({
      contentType: 'text/javascript',
      body: source.replace(/ as createWalletConnectProvider\b/, ' as bundledProvider') +
        '\nexport const createWalletConnectProvider = window.honeyFixture.createProvider;',
    });
  });

  const sign = { kind: 'agreement.sign' };
  const create = { kind: 'conviction.addSignalingProposal' };
  const tx = intent => ({
    intent, from: actor, to: other, data: intent.kind === sign.kind ? '0x01' : '0x02', value: '0',
    deployment: 'test-dao', chainId: 100,
    contract: intent.kind === sign.kind ? 'Agreement' : 'ConvictionVoting',
    simulation: { status: 'success', blockNumber: '1', blockHash },
  });

  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(5);
    const input = route.request().postDataJSON();
    let json;
    if (path === 'networks') json = {
      selected: 'deployment', networks: [{ id: 'deployment' }], communityWrites: true, publicOrigin,
      ...(enabled && { walletConnectProjectId: projectId }),
    };
    else if (path === 'signing-binding') json = { allowed: true, chainId: 100, checkpoint: { blockNumber: 1, blockHash } };
    else if (path === 'auth/session') json = { account: signedIn ? actor : null };
    else if (path === 'auth/challenge') json = { nonce: 'synthetic', message: 'Fixture sign-in' };
    else if (path === 'auth/sign-in') {
      assert.deepEqual(input, { nonce: 'synthetic', signature: 'synthetic signature' });
      signedIn = true;
      json = { account: actor };
    } else if (path === 'auth/sign-out') {
      signedIn = false;
      json = {};
    } else if (path === 'proposal-config') json = { creationStatus: 'ready', token };
    else if (path === 'preview/proposal-create') {
      json = {
        step: signedAgreement ? 'proposal' : 'sign', collateralRaw: '0',
        sequence: signedAgreement ? [create] : [sign, create],
        tx: tx(signedAgreement ? create : sign),
      };
    } else if (path === 'signing-check') {
      const checked = tx(input.intent);
      json = { tx: checked, simulation: checked.simulation };
    } else if (path === 'signing-receipt') {
      receipts.push(input);
      json = { hash: input.hash, block: '2', ...(input.intent.kind === create.kind && { proposalId: '42' }) };
    } else if (path === 'wallet-balance') json = { balanceRaw: '1000000000000000000', token };
    else if (path === 'index-status') json = {};
    else if (path === 'community-profile') json = { profiles: {} };
    else if (path === 'identity') json = {};
    else if (path === 'proposals') json = { rows: [] };
    if (json) await route.fulfill({ json });
    else await route.fallback();
  });

  const signIn = page.locator('#wallet-connect');
  const choice = page.getByRole('button', { name: 'WalletConnect', exact: true });
  await open(request);
  await signIn.waitFor();
  assert.equal(await choice.count(), 0);
  assert.equal(providerLoads, 0);

  enabled = true;
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'WalletConnect' });
  async function pair(opener = signIn) {
    await opener.click();
    await choice.click();
    await dialog.getByText('Scan with your wallet app').waitFor();
    await page.evaluate(() => window.honeyFixture.approve());
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Review in Honey' }).waitFor();
  }

  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  assert(await page.getByRole('button', { name: 'Browser wallet', exact: true }).isVisible());
  await choice.focus();
  await page.keyboard.press('Enter');
  await dialog.getByText('Scan with your wallet app').waitFor();
  const qr = dialog.getByRole('img', { name: 'WalletConnect QR code' });
  assert.match(await qr.getAttribute('src'), /^data:image\/png;base64,/);
  assert.equal(await qr.evaluate(el => el.naturalWidth), 256);
  const deepLink = dialog.getByRole('link', { name: 'Open wallet' });
  assert.equal(await deepLink.getAttribute('href'), uri);
  const bounds = await dialog.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 320);
  assert(await dialog.getByRole('button', { name: 'Cancel' }).evaluate(el => el === document.activeElement));
  await page.keyboard.press('Shift+Tab');
  assert(await deepLink.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'wallet-connect');

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await pair();
  assert.deepEqual(await page.evaluate(() => window.honeyFixture.config), { projectId, origin: publicOrigin, chainId: 100 });
  const calls = () => page.evaluate(() => window.honeyFixture.requests);
  assert((await calls()).some(call => call.method === 'personal_sign' && call.params[1] === actor));
  assert((await calls()).some(call => call.method === 'wallet_switchEthereumChain' && call.params[0].chainId === '0x64'));

  await page.getByRole('button', { name: 'Review in Honey' }).click();
  await page.getByRole('button', { name: 'Accept the Agreement', exact: true }).click();
  await page.getByRole('button', { name: 'Create signaling proposal', exact: true }).click();
  await page.getByText("You can tell your agent it's done.", { exact: true }).waitFor();
  assert.deepEqual(receipts, [
    { from: actor, intent: sign, hash: hashes[0] }, { from: actor, intent: create, hash: hashes[1] },
  ]);
  assert.deepEqual((await calls()).filter(call => call.method === 'eth_sendTransaction').map(call => call.params[0].data), ['0x01', '0x02']);
  assert(!(await calls()).some(call => call.method.startsWith('wallet_sendCalls')));
  await page.getByRole('button', { name: 'Done', exact: true }).click();

  await page.locator('#wallet-account').click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByText('Wallet disconnected from this app.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.honeyFixture.disconnects), 1);

  // A wallet-side drop releases an unanswered transaction and the member can pair again.
  signedAgreement = false;
  await page.reload();
  await pair();
  await page.getByRole('button', { name: 'Review in Honey' }).click();
  await page.evaluate(() => { window.honeyFixture.hold = true; });
  await page.getByRole('button', { name: 'Accept the Agreement', exact: true }).click();
  await page.waitForFunction(() => window.honeyFixture.requests.some(call => call.method === 'eth_sendTransaction'));
  await page.evaluate(() => window.honeyFixture.drop());
  const message = 'WalletConnect disconnected. Reconnect to continue.';
  await page.locator('#wallet-status').getByText(message, { exact: true }).waitFor();
  await page.locator('.tx-status[role=alert]').getByText(message, { exact: true }).waitFor();
  await pair(page.getByRole('button', { name: 'Reconnect wallet', exact: true }));
  assert.equal(await page.evaluate(() => window.honeyFixture.sent), 0);
  console.log('PASS: WalletConnect option, keyboard QR, switch and sign-in, two checked receipts, disconnect and reconnect');
});
