import assert from 'node:assert/strict';
import { actor, other, withSyntheticBrowser } from './fixture-browser-helper.mjs';

const blockHash = '0x' + 'ab'.repeat(32);
const hashes = ['11', '22', '33'].map(byte => '0x' + byte.repeat(32));
const uri = 'wc:' + 'ab'.repeat(32) + '@2?relay-protocol=irn&symKey=' + 'cd'.repeat(32);
const projectId = 'fixture-project';
const publicOrigin = 'https://honey.example.test';
const token = { symbol: 'DEMOHNY', decimals: 18 };
const ten = '10000000000000000000';
const request = 'request/' + Buffer.from(JSON.stringify({
  v: 1, chainId: 100, account: actor, action: 'proposal.create',
  params: { title: 'Fixture proposal', link: 'https://example.test/topic', amount: '0', stable: false },
})).toString('base64url');

process.env.HONEY_WALLETCONNECT_PROJECT_ID = projectId;
await withSyntheticBrowser({}, async ({ page, open }) => {
  page.setDefaultTimeout(8_000);
  await page.setViewportSize({ width: 320, height: 640 });
  let providerLoads = 0, enabled = false, signedIn = false, mined = 0;
  const receipts = [];
  await page.exposeFunction('mineSyntheticReceipt', hash => {
    assert.equal(hash, hashes[mined]);
    mined++;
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
                methods: [
                  'eth_sendTransaction', 'personal_sign', 'wallet_switchEthereumChain',
                  'wallet_getCapabilities', 'wallet_sendCalls', 'wallet_getCallsStatus',
                ],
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
          if (method === 'wallet_getCapabilities') {
            return {'0x64':fixture.atomic ? {atomic:{status:'supported'}} : {atomic:{status:'unsupported'}}};
          }
          if (method === 'wallet_sendCalls') {
            return new Promise(resolve => { fixture.approveTransaction = () => resolve({id:'fixture-batch'}); });
          }
          if (method === 'wallet_getCallsStatus') {
            return {id:params[0], chainId:'0x64', atomic:true, status:200, receipts:[{transactionHash:hashes[0], status:'0x1'}]};
          }
          if (method === 'eth_sendTransaction') {
            if (fixture.hold) return new Promise(() => {});
            return new Promise(resolve => { fixture.approveTransaction = () => resolve(hashes[fixture.sent++]); });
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

  const deposit = {kind:'agreement.approveAndStake', amount:ten};
  const allow = {kind:'agreement.allowCollateralManager', amount:ten};
  const create = {kind:'conviction.addSignalingProposal'};
  const steps = [
    {intent:deposit, to:other, data:'0x01', contract:'Honey'},
    {intent:allow, to:other, data:'0x02', contract:'AgreementStaking'},
    {intent:create, to:other, data:'0x03', contract:'ConvictionVoting'},
  ];
  const remainingCalls = () => steps.slice(mined).map(({intent, to, data}) => ({intent, to, data}));
  const tx = () => ({
    ...steps[mined], from:actor, value:'0', deployment:'test-dao', chainId:100,
    ...(mined < 2 && {fundingIntent:create}),
    simulation:{status:'success', blockNumber:'1', blockHash},
  });
  let identifyProposal = true;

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
        step: ['stake', 'manager', 'proposal'][mined], collateralRaw:ten,
        sequence: steps.slice(mined).map(({intent, to}) => ({...intent, to})),
        tx:{...tx(), calls:remainingCalls()},
      };
    } else if (path === 'signing-check') {
      const checked = tx();
      assert.deepEqual(input.intent, checked.intent);
      json = {tx:checked, simulation:checked.simulation, calls:remainingCalls()};
    } else if (path === 'signing-receipt') {
      receipts.push(input);
      json = { status: 'success', hash: input.hash, block: '2', ...(input.intent.kind === create.kind && identifyProposal && { proposalId: '42' }) };
    } else if (path === 'wallet-balance') json = { balanceRaw: '20000000000000000000', token };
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
  await page.waitForURL('**/#/proposal/new');
  await signIn.waitFor();
  const review = page.getByRole('dialog', {name:'Confirmation'});
  const start = review.getByRole('button', {name:'Start wallet confirmation'});
  const notice = 'Your agent prepared this. Check every detail. Your wallet signs only what you approve.';
  await review.getByText(notice, {exact:true}).waitFor();
  await review.getByText('Connect your wallet to review this request.', {exact:true}).waitFor();
  assert.equal(await choice.count(), 0);
  assert.equal(providerLoads, 0);

  enabled = true;
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'WalletConnect' });
  const transactionRequests = () => page.evaluate(() => window.honeyFixture.requests.filter(
    call => ['eth_sendTransaction', 'wallet_sendCalls'].includes(call.method)));
  async function pair(opener = review.getByRole('button', {name:'Connect wallet', exact:true})) {
    const before = await transactionRequests();
    await opener.click();
    await choice.click();
    await dialog.getByText('Scan with your wallet app').waitFor();
    await page.evaluate(() => window.honeyFixture.approve());
    await dialog.waitFor({ state: 'hidden' });
    await start.waitFor();
    await review.getByText(notice, {exact:true}).waitFor();
    assert.deepEqual(await transactionRequests(), before);
  }

  await review.getByRole('button', { name: 'Connect wallet', exact: true }).click();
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
  await pair(signIn);
  assert.deepEqual(await transactionRequests(), []);
  assert.deepEqual(await page.evaluate(() => window.honeyFixture.config), { projectId, origin: publicOrigin, chainId: 100 });
  const calls = () => page.evaluate(() => window.honeyFixture.requests);
  assert((await calls()).some(call => call.method === 'personal_sign' && call.params[1] === actor));
  assert((await calls()).some(call => call.method === 'wallet_switchEthereumChain' && call.params[0].chainId === '0x64'));

  const status = page.locator('.tx-status');
  const applyWalletApproval = () => page.evaluate(() => window.honeyFixture.approveTransaction());
  await page.getByText('3 wallet requests planned', {exact:true}).waitFor();
  await start.click();
  for (const [index, label] of ['deposit 10 DEMOHNY', 'allow the Agreement to use 10 DEMOHNY as a deposit', 'create signaling proposal'].entries()) {
    await status.getByText(`Step ${index + 1} of 3: ${label}. Approve it in your wallet.`, {exact:true}).waitFor();
    assert.equal(receipts.length, index);
    await applyWalletApproval();
  }
  await page.waitForURL('**/#/proposal/42');
  await page.getByText("You can tell your agent it's done.", {exact:true}).waitFor();
  assert.deepEqual(receipts, steps.map(({intent}, index) => ({
    from:actor, intent, ...(index < 2 && {fundingIntent:create}), hash:hashes[index],
  })));
  assert.deepEqual((await calls()).filter(call => call.method === 'eth_sendTransaction').map(call => call.params[0].data), ['0x01', '0x02', '0x03']);
  assert((await calls()).some(call => call.method === 'wallet_getCapabilities'));
  assert(!(await calls()).some(call => call.method === 'wallet_sendCalls'));

  async function disconnect() {
    await page.locator('#wallet-account').click();
    await page.getByRole('button', {name:'Sign out', exact:true}).click();
    await page.getByText('Wallet disconnected from this app.', {exact:true}).waitFor();
    assert.equal(await page.evaluate(() => window.honeyFixture.disconnects), 1);
  }
  await disconnect();

  mined = 0;
  identifyProposal = false;
  receipts.length = 0;
  await open(request);
  await page.waitForURL('**/#/proposal/new');
  await page.reload();
  await page.evaluate(() => { window.honeyFixture.atomic = true; });
  await pair();
  for (const label of ['Deposit 10 DEMOHNY', 'Allow the Agreement to use 10 DEMOHNY as a deposit', 'Create signaling proposal']) {
    await page.getByText(label, {exact:true}).waitFor();
  }
  await page.getByText('1 wallet request planned', {exact:true}).waitFor();
  await start.click();
  await status.getByText('Approve all the listed steps in your wallet.', {exact:true}).waitFor();
  await applyWalletApproval();
  await status.getByText('The receipt did not identify the new proposal.', {exact:true}).waitFor();
  assert.equal(await page.getByText("You can tell your agent it's done.", {exact:true}).count(), 0);
  identifyProposal = true;
  await page.getByRole('button', {name:'Check confirmation again'}).click();
  await page.waitForURL('**/#/proposal/42');
  await page.getByText("You can tell your agent it's done.", {exact:true}).waitFor();
  const batchCalls = (await calls()).filter(call => call.method === 'wallet_sendCalls');
  assert.deepEqual(batchCalls, [{
    method:'wallet_sendCalls',
    params:[{version:'2.0.0', chainId:'0x64', from:actor, atomicRequired:true,
      calls:steps.map(({to, data}) => ({to, data, value:'0x0'}))}],
  }]);
  assert(!(await calls()).some(call => call.method === 'eth_sendTransaction'));
  assert.deepEqual(receipts.slice(-3), steps.map(({intent}, index) => ({
    from:actor, intent, ...(index < 2 && {fundingIntent:create}), walletBatch:true, hash:hashes[0],
  })));
  await disconnect();

  // A wallet-side drop releases an unanswered transaction and the member can pair again.
  mined = 0;
  await open(request);
  await page.waitForURL('**/#/proposal/new');
  await page.reload();
  await pair();
  await page.evaluate(() => { window.honeyFixture.hold = true; });
  await start.click();
  await page.waitForFunction(() => window.honeyFixture.requests.some(call => call.method === 'eth_sendTransaction'));
  await page.evaluate(() => window.honeyFixture.drop());
  const message = 'WalletConnect disconnected. Reconnect to continue.';
  await page.locator('#wallet-status').getByText(message, { exact: true }).waitFor();
  await page.locator('.tx-status[role=alert]').getByText(message, { exact: true }).waitFor();
  await pair(page.getByRole('button', { name: 'Reconnect wallet', exact: true }));
  assert.equal(await page.evaluate(() => window.honeyFixture.sent), 0);
  console.log('PASS: WalletConnect option, keyboard QR, switch and sign-in, sequential receipts, atomic batch with proposal ID verification, disconnect and reconnect');
});
