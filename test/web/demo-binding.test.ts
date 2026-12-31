import { afterEach, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { encodeAbiParameters, encodeFunctionResult, getAddress, parseAbi, toFunctionSelector, type PublicClient } from 'viem';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { preparePilot } from '../../src/web/demo-binding.js';
import { createDemoServer, openDemo } from '../../src/web/demo-server.js';
import { inProcessRequest, fixtureOrigin } from './in-process-http.js';
import { scratchRoot } from './scratch.js';
import { checkpoint, fixtureAddress, syntheticAddresses, syntheticDeployment } from './approved-fixture.js';

const addresses = syntheticAddresses;
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const implementation = fixtureAddress(110);
const original = syntheticDeployment().verifiedBinding.deployment;
const manifest = {
  schemaVersion: 1, kind: 'test-dao', chainId: 100,
  sourceBlock: { blockNumber: Number(checkpoint.blockNumber), blockHash: checkpoint.blockHash },
  contracts: {
    ...original.contracts,
    KeeperCore: { address: fixtureAddress(111), uupsImplementation: implementation },
    DisputeKit: { address: fixtureAddress(112), uupsImplementation: implementation },
    IdentityStakeRegistry: { address: fixtureAddress(113) },
    IdentityArbitrator: { address: fixtureAddress(114) },
  },
  tokens: { HNY: addresses.honey },
  collateralSpender: addresses.spender, agreementAdapter: addresses.adapter,
  agreementArbitrators: [addresses.adapter], agreementStakingFactory: addresses.factory,
  court: { keeperCourtId: 7, adapterFromBlock: 40 },
};

function mockClient() {
  const pin = original.contracts.Agreement!.proxy!;
  return {
    getBlockNumber: vi.fn(async () => 45n),
    getChainId: vi.fn(async () => 100),
    getBlock: vi.fn(async () => ({ hash: checkpoint.blockHash })),
    getCode: vi.fn(async () => '0x1234'),
    getStorageAt: vi.fn(async () => '0x' + '0'.repeat(24) + implementation.slice(2)),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => ({
      kernel: pin.kernel, appId: pin.appId, getApp: pin.implementation,
      getCurrentSettingId: 0n, getSetting: [addresses.adapter],
      stakingFactory: addresses.factory, getInstance: addresses.pool,
    })[functionName]),
  };
}

it('maps the verified test DAO and checks current pins on the same client', async () => {
  const client = mockClient();
  const binding = preparePilot(manifest, 'https://rpc.example.test', { GNOSIS_LOGS_PAGE_BLOCKS: '123' }, client as unknown as PublicClient);
  expect(client.getBlockNumber).not.toHaveBeenCalled();
  const verified = await binding.verify();
  expect(binding.profile).toMatchObject({ adapter: addresses.adapter, identityRegistry: addresses.registry, proposalFromBlock: '42', logsPageBlocks: 123 });
  expect(verified.deployment.agreementStakingFactory).toBe(addresses.factory);
  expect(verified.client).toBe(client);
  expect(verified.publicCourt).toBeUndefined();
  expect(binding.profile.drawRng).toBeUndefined();
  expect(binding.profile.drawRngCodeHash).toBeUndefined();
  expect(client.getCode).toHaveBeenCalledWith({ address: addresses.honey, blockNumber: 45n });
  client.getBlock.mockResolvedValue({ hash: `0x${'ff'.repeat(32)}` });
  await expect(binding.verify()).rejects.toThrow(/source block hash mismatch/);
  expect(binding.profile.drawRng).toBeUndefined();
});

it('refuses invalid manifest inputs before querying the provider', async () => {
  const client = mockClient();
  expect(() => preparePilot({ ...manifest, rpcUrl: 'https://rpc.example.test' },
    'https://rpc.example.test', {}, client as unknown as PublicClient)).toThrow(/must not contain rpcUrl/);
  expect(client.getBlockNumber).not.toHaveBeenCalled();
  const missing = spawnSync(process.execPath, ['bin/honey-demo.mjs', 'serve', '--test-dao-manifest', 'missing.json'], { encoding: 'utf8' });
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain('DAO verification failed');
});

it('serves through failed startup verification, resumes writes and pauses again on verification loss', async () => {
  const dataDir = mkdtempSync(join(scratchRoot(), 'demo-serve-'));
  const path = join(dataDir, 'test-manifest.json');
  writeFileSync(path, JSON.stringify(manifest));
  const endpoint = 'https://rpc.example.test/fixture-key';
  vi.stubEnv('GNOSIS_RPC_URL', endpoint);
  vi.stubEnv('HONEY_APP_DATA_DIR', dataDir);
  vi.stubEnv('GNOSIS_LOGS_RPC_URL', undefined);
  vi.stubEnv('GNOSIS_LOGS_PAGE_BLOCKS', undefined);
  vi.stubEnv('HONEY_SUBGRAPH_URL', undefined);

  const pin = original.contracts.Agreement!.proxy!;
  const abi = parseAbi([
    'function kernel() view returns (address)',
    'function appId() view returns (bytes32)',
    'function getApp(bytes32 namespace, bytes32 appId) view returns (address)',
    'function getCurrentSettingId() view returns (uint256)',
    'function getSetting(uint256 id) view returns (address,address,string,bytes)',
    'function stakingFactory() view returns (address)',
    'function getInstance(address token) view returns (address)',
  ]);
  const values = {
    kernel: pin.kernel, appId: pin.appId, getApp: pin.implementation, getCurrentSettingId: 0n,
    getSetting: [getAddress(addresses.adapter), getAddress(addresses.adapter), '', '0x'],
    stakingFactory: addresses.factory, getInstance: addresses.pool,
  };
  let failure: 'quota' | 'network' | undefined = 'quota';
  let changedBlock = false;
  const methods: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe(endpoint);
    const parsed = JSON.parse(String(init.body));
    const batch = Array.isArray(parsed);
    const calls = batch ? parsed : [parsed];
    for (const call of calls) methods.push(call.method);
    if (failure === 'quota') return new Response('Quota exceeded', { status: 429 });
    if (failure === 'network') throw Error('Could not reach ' + endpoint);
    const responses = calls.map(({ method, id, params }) => {
      let result;
      switch (method) {
        case 'eth_blockNumber': result = '0x2d'; break;
        case 'eth_chainId': result = '0x64'; break;
        case 'eth_getCode': result = '0x1234'; break;
        case 'eth_getBlockByNumber':
          result = { number: params[0], hash: changedBlock ? '0x' + 'ff'.repeat(32) : checkpoint.blockHash };
          break;
        case 'eth_getStorageAt': result = encodeAbiParameters([{ type: 'address' }], [implementation]); break;
        case 'eth_call': {
          const fn = abi.find(item => toFunctionSelector(item) === params[0].data.slice(0, 10));
          if (!fn) throw Error('Unexpected fixture call');
          result = encodeFunctionResult({ abi, functionName: fn.name, result: values[fn.name] as never });
          break;
        }
        default: throw Error('Unexpected fixture RPC method');
      }
      return { jsonrpc: '2.0', id, result };
    });
    return Response.json(batch ? responses : responses[0]);
  });
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  let server: Awaited<ReturnType<typeof createDemoServer>> | undefined;
  try {
    const candidate = await openDemo(path, true);
    vi.useFakeTimers();
    server = await createDemoServer(candidate);
    const request = (route: string, method = 'GET', body?: object) => inProcessRequest(server!, route, method, {
      'x-honey-read': '1', origin: fixtureOrigin, 'content-type': 'application/json',
    }, body && Buffer.from(JSON.stringify(body)));
    const auth = () => request('/api/auth/challenge', 'POST', { address: addresses.registry });
    const networks = async () => JSON.parse((await request('/api/networks')).body.toString());
    expect(methods).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    server.emit('listening');
    await vi.advanceTimersByTimeAsync(10);
    expect((await request('/')).status).toBe(200);
    expect(await networks()).toMatchObject({ communityWrites: false, verificationPaused: true });
    expect((await auth()).body.toString()).toContain('Requests are paused until the configured deployment verifies.');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(methods).toEqual(['eth_blockNumber']);
    failure = 'network';
    await vi.advanceTimersByTimeAsync(11);
    expect(methods).toEqual(['eth_blockNumber', 'eth_blockNumber']);
    expect(stdout.mock.calls).toEqual([['Honey deployment verification paused.']]);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(methods).toHaveLength(2);
    failure = undefined;
    await vi.advanceTimersByTimeAsync(500);
    expect(await networks()).toMatchObject({ communityWrites: true });
    expect((await auth()).status).toBe(200);
    expect((await request('/api/signing-binding')).status).toBe(200);

    changedBlock = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await networks()).toMatchObject({ communityWrites: false, verificationPaused: true });
    expect((await auth()).status).toBe(503);
    changedBlock = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await auth()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(299_480);
    expect(stdout.mock.calls.slice(0, -1)).toEqual([
      ['Honey deployment verification paused.'], ['Honey deployment verified.'],
      ['Honey deployment verification paused.'], ['Honey deployment verified.'],
    ]);
    const line = stdout.mock.calls.at(-1)?.[0] as string;
    const count = (method: string) => methods.filter(value => value === method).length;
    expect(line).toBe('Honey RPC calls (process totals) ' + JSON.stringify({
      eth_blockNumber: count('eth_blockNumber'), eth_call: count('eth_call'), eth_chainId: count('eth_chainId'),
      eth_getBlockByNumber: count('eth_getBlockByNumber'), eth_getCode: count('eth_getCode'),
      eth_getStorageAt: count('eth_getStorageAt'),
    }));
    expect(stderr).not.toHaveBeenCalled();
  } finally {
    server?.emit('close');
    vi.useRealTimers();
    stdout.mockRestore();
    stderr.mockRestore();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
