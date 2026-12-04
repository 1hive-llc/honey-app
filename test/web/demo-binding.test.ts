import { expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import type { PublicClient } from 'viem';
import { bindPilot } from '../../src/web/demo-binding.js';
import { monitorBinding } from '../../src/web/demo-server.js';
import { listen, webServer } from '../../src/web/server.js';
import { checkpoint, fixtureAddress, syntheticAddresses, syntheticDeployment } from './approved-fixture.js';

const addresses = syntheticAddresses;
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
  const binding = await bindPilot(manifest, 'https://rpc.example.test', {}, client as unknown as PublicClient);
  expect(binding.profile).toMatchObject({ adapter: addresses.adapter, identityRegistry: addresses.registry, proposalFromBlock: '42' });
  expect(binding.verifiedBinding.deployment.agreementStakingFactory).toBe(addresses.factory);
  expect(binding.verifiedBinding.client).toBe(client);
  expect(client.getCode).toHaveBeenCalledWith({ address: addresses.honey, blockNumber: 45n });
  client.getBlock.mockResolvedValue({ hash: `0x${'ff'.repeat(32)}` });
  await expect(binding.verify()).rejects.toThrow(/source block hash mismatch/);
});

it('refuses invalid manifest inputs before querying the provider', async () => {
  const client = mockClient();
  await expect(bindPilot({ ...manifest, rpcUrl: 'https://rpc.example.test' },
    'https://rpc.example.test', {}, client as unknown as PublicClient)).rejects.toThrow(/must not contain rpcUrl/);
  expect(client.getBlockNumber).not.toHaveBeenCalled();
  const missing = spawnSync(process.execPath, ['bin/honey-demo.mjs', 'serve', '--test-dao-manifest', 'missing.json'], { encoding: 'utf8' });
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain('DAO verification failed');
});

it('pauses API dispatch on changed pins and resumes on recovery', async () => {
  const close = vi.fn(async () => 0);
  const start = vi.fn(async () => ({ run: async () => ({}), close }));
  const verify = vi.fn(async () => {});
  const monitor = monitorBinding(verify, start, true);
  await monitor.start();
  const binding = syntheticDeployment();
  const server = webServer(binding.profile, monitor.run, 'profile', 20000, { ...binding, available: monitor.available },
    { dataDir: '.test-state/demo-monitor' });
  const base = await listen(server, 0);
  const status = async () => (await fetch(base + '/api/networks', { headers: { 'x-honey-read': '1' } })).status;
  try {
    expect(await status()).toBe(200);
    verify.mockRejectedValueOnce(Object.assign(Error('throttled'), { status: 429 }));
    await monitor.recheck();
    expect(await status()).toBe(200);
    verify.mockRejectedValueOnce(Error('changed proxy'));
    await monitor.recheck();
    expect(await status()).toBe(503);
    expect(close).toHaveBeenCalledTimes(1);
    await monitor.recheck();
    expect(await status()).toBe(200);
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    await monitor.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
