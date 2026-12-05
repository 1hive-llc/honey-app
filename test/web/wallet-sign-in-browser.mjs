import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { DEPLOYMENT_REFUSAL } from '../../src/web/app/wallet.js';

const origin = 'https://honey.test';
const account = '0x' + '11'.repeat(20);
const hash = '0x' + 'aa'.repeat(32);
const switchRequest = { method: 'wallet_switchEthereumChain', params: [{ chainId: '0x64' }] };
const addRequest = {
  method: 'wallet_addEthereumChain',
  params: [{
    chainId: '0x64',
    chainName: 'Gnosis',
    nativeCurrency: { name: 'xDAI', symbol: 'xDAI', decimals: 18 },
    rpcUrls: ['https://rpc.gnosischain.com'],
    blockExplorerUrls: ['https://gnosisscan.io'],
  }],
};
const switchMessage = 'Switch your wallet to Gnosis to sign in.';
const scenarios = [
  { name: 'switch then sign in', switches: [switchRequest] },
  { name: 'add then sign in', unknownChain: true, autoSwitchOnAdd: true, switches: [switchRequest, addRequest] },
  { name: 'add, switch, then sign in', unknownChain: true, switches: [switchRequest, addRequest, switchRequest] },
  ...[1280, 390].map(width => ({ name: 'switch rejected', width, switchError: 4001, error: switchMessage, switches: [switchRequest] })),
  { name: 'wallet stays on the wrong chain', ignoreSwitch: true, error: switchMessage, switches: [switchRequest] },
  { name: 'signature rejected', startOnGnosis: true, rejectSignature: true, error: 'Signature request rejected.', switches: [] },
  { name: 'checkpoint mismatch', mismatch: true, error: DEPLOYMENT_REFUSAL, switches: [switchRequest] },
  { name: 'other provider error', switchError: -32603, error: 'Wallet network unavailable.', switches: [switchRequest] },
];

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'],
});
try {
  for (const scenario of scenarios) {
    const width = scenario.width ?? 1280;
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const authCalls = [];
    let session = null;
    await page.addInitScript(({ account, hash, scenario }) => {
      let chain = scenario.startOnGnosis ? '0x64' : '0x1';
      let knowsChain = !scenario.unknownChain;
      const listeners = new Map();
      const switchToGnosis = () => {
        chain = '0x64';
        listeners.get('chainChanged')?.(chain);
      };
      const walletError = (code, message = 'Synthetic wallet error') => Object.assign(Error(message), { code });
      window.walletCalls = [];
      window.ethereum = {
        on(event, listener) { listeners.set(event, listener); },
        async request(request) {
          window.walletCalls.push(request);
          switch (request.method) {
            case 'eth_accounts':
            case 'eth_requestAccounts': return [account];
            case 'eth_chainId': return chain;
            case 'wallet_switchEthereumChain':
              if (scenario.switchError) throw walletError(scenario.switchError, 'Wallet network unavailable.');
              if (!knowsChain) throw walletError(4902);
              if (!scenario.ignoreSwitch) switchToGnosis();
              return null;
            case 'wallet_addEthereumChain':
              knowsChain = true;
              if (scenario.autoSwitchOnAdd) switchToGnosis();
              return null;
            case 'eth_getBlockByNumber':
              if (chain !== '0x64') throw Error('Unexpected checkpoint request before switching');
              return { hash: scenario.mismatch ? '0x' + 'bb'.repeat(32) : hash };
            case 'personal_sign':
              if (scenario.rejectSignature) throw walletError(4001);
              return '0x1234';
            default: throw Error('Unexpected wallet request ' + request.method);
          }
        },
      };
    }, { account, hash, scenario });

    // Fulfil every app request from the checkout or an inline fixture. No server or RPC is needed.
    await page.route('**/*', async route => {
      const { origin: requestOrigin, pathname } = new URL(route.request().url());
      if (requestOrigin !== origin) return route.abort();
      switch (pathname) {
        case '/api/networks':
          return route.fulfill({ json: { selected: 'deployment', networks: [{ id: 'deployment' }], communityWrites: true } });
        case '/api/signing-binding':
          return route.fulfill({ status: 403, json: { error: { message: 'Wallet transactions are unavailable.' } } });
        case '/api/wallet-binding':
          return route.fulfill({ json: { allowed: true, chainId: 100, checkpoint: { blockNumber: 1, blockHash: hash } } });
        case '/api/auth/session':
          return route.fulfill({ json: { account: session } });
        case '/api/auth/challenge':
          authCalls.push([pathname, route.request().postDataJSON()]);
          return route.fulfill({ json: { nonce: 'synthetic', message: 'Synthetic challenge' } });
        case '/api/auth/sign-in':
          authCalls.push([pathname, route.request().postDataJSON()]);
          session = account;
          return route.fulfill({ json: { account } });
      }
      if (pathname.startsWith('/api/')) return route.fulfill({ json: { rows: [] } });
      if (pathname === '/amount.js') {
        return route.fulfill({ path: fileURLToPath(import.meta.resolve('@1hive/honey-sdk/format-amount')) });
      }
      const asset = pathname === '/' ? '/index.html' : pathname;
      if (!/^\/(?:fonts\/)?[\w.-]+\.(?:html|js|css|json|woff2)$/.test(asset)) return route.fulfill({ status: 404 });
      return route.fulfill({ path: fileURLToPath(new URL('../../src/web/app' + asset, import.meta.url)) });
    });

    await page.goto(origin + '/#/forum');
    const connect = page.getByRole('button', { name: 'Sign in', exact: true });
    await connect.click();
    if (scenario.error) {
      const errorBox = page.locator('#wallet-connect-error');
      await errorBox.getByText(scenario.error, { exact: true }).waitFor();
      const retry = errorBox.getByRole('button', { name: 'Try again', exact: true });
      await retry.waitFor();
      assert.equal(await retry.isEnabled(), true);
      assert.equal(await connect.isVisible(), true);
      assert.equal(await page.locator('#wallet-connect-live').textContent(), scenario.error);
      if (scenario.width && process.env.HONEY_SCREENSHOT_DIR) {
        const bounds = await errorBox.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
        await page.screenshot({ path: join(process.env.HONEY_SCREENSHOT_DIR, 'wallet-switch-rejected-' + width + '.png') });
      }
    } else {
      const wallet = page.locator('#wallet-account[aria-label="Wallet ' + account + ', signed in"]');
      await wallet.click();
      await page.getByText('Signed in', { exact: true }).waitFor();
      assert.equal(await page.getByText('Wrong network', { exact: true }).isVisible(), false);
    }

    const requests = await page.evaluate(() => window.walletCalls);
    assert.deepEqual(requests.filter(({ method }) => method.startsWith('wallet_')), scenario.switches);
    const checkpoint = requests.findIndex(({ method }) => method === 'eth_getBlockByNumber');
    const signatures = requests.filter(({ method }) => method === 'personal_sign');
    if (!scenario.error || scenario.rejectSignature) {
      assert.deepEqual(signatures, [{
        method: 'personal_sign',
        params: ['0x' + Buffer.from('Synthetic challenge').toString('hex'), account],
      }]);
      assert.ok(checkpoint > requests.findLastIndex(request => request.method.startsWith('wallet_')));
      assert.ok(checkpoint < requests.findIndex(({ method }) => method === 'personal_sign'));
    } else {
      assert.deepEqual(signatures, []);
    }
    if (scenario.mismatch) assert.deepEqual(requests[checkpoint]?.params, ['0x1', false]);
    assert.deepEqual(authCalls, scenario.error
      ? scenario.rejectSignature ? [['/api/auth/challenge', { address: account }]] : []
      : [['/api/auth/challenge', { address: account }], ['/api/auth/sign-in', { nonce: 'synthetic', signature: '0x1234' }]]);
    console.log('PASS ' + scenario.name + (scenario.width ? ' at width ' + width : ''));
    await page.close();
  }
} finally {
  await browser.close();
}
