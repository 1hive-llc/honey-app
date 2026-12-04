// Synthetic wallet sessions for browser smokes. Keys exist only in this process.
const { tsImport } = require('tsx/esm/api');
const { mkdtempSync, rmSync } = require('node:fs');

const { join } = require('node:path');
const { generatePrivateKey, privateKeyToAccount } = require('viem/accounts');
exports.start = async browser => {
  const { scratchRoot } = await tsImport('./scratch.ts', __filename);
  const { webServer, listen } = await tsImport('../../src/web/server.ts', __filename);
  const { query } = await tsImport('../../src/web/queries.ts', __filename);
  const { profile, fixture } = await tsImport('./fixture.ts', __filename);
  const { participants } = await tsImport('../../src/web/wiki-fixture.ts', __filename);
  const names = ['wren.eth', 'meadow.eth', 'finch.eth', 'sparrow.eth'];
  const wallets = Object.fromEntries(names.map(name => [name, privateKeyToAccount(generatePrivateKey())]));
  const accounts = Object.fromEntries(names.map(name => [wallets[name].address.toLowerCase(), name]));
  const standing = {
    standing: (address, topic) => participants[accounts[address.toLowerCase()]]?.standing[topic] || 'none',
    attested: address => !!participants[accounts[address.toLowerCase()]] && participants[accounts[address.toLowerCase()]].humanityDepositRaw !== '0',
  };
  const dir = mkdtempSync(join(scratchRoot(), 'honey-smoke-'));
  const deps = fixture({ challenge: true });
  const server = webServer(profile, q => query(profile, q, deps), 'fixture', 20000, undefined, { dataDir: dir, standing, accounts, fixtureWrites: true });
  const url = await listen(server, 0);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let selected = wallets['wren.eth'];
  await context.exposeBinding('fixtureWallet', async (_source, method, params) => {
    if (method === 'eth_chainId') return '0x7a69';
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [selected.address];
    if (method === 'personal_sign') return selected.signMessage({ message: { raw: params[0] } });
    if (method === 'eth_signTypedData_v4') { const typed = JSON.parse(params[1]); delete typed.types.EIP712Domain; typed.message.expiry = BigInt(typed.message.expiry); return selected.signTypedData(typed); }
    throw Error(`Unsupported wallet method ${method}`);
  });
  await context.addInitScript(() => { window.ethereum = { request: ({method, params = []}) => window.fixtureWallet(method, params) }; });
  const page = await context.newPage();
  const signIn = async name => {
    const connected = page.locator('#wallet-account[aria-label$=", signed in"]');
    if (await connected.isVisible()) { await page.locator('#wallet-account').click(); await page.locator('#wallet-disconnect').click(); }
    selected = wallets[name];
    await page.locator('#wallet-connect').click();
    await connected.waitFor();
  };
  const close = async () => { await context.close(); await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); };
  return { url, page, signIn, close, wallets };
};
