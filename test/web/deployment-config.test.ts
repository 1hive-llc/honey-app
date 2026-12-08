import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { scratchRoot } from './scratch.js';
import { spawnSync } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { bindApprovedDeployment, prepareApprovedDeployment } from '../../src/web/deployment-config.js';
import { inProcessRequest, fixtureOrigin } from './in-process-http.js';
import { countedFetch } from '../../src/web/rpc-metrics.js';
import { listen, webServer } from '../../src/web/server.js';
import { checkpoint, syntheticAddresses, syntheticDeployment } from './approved-fixture.js';

const rpc = 'https://rpc.example.test';
const sdkDeployment = syntheticDeployment().verifiedBinding.deployment;
const manifest = {
  version: 1, dao: syntheticAddresses.dao,
  deployment: { ...sdkDeployment, label: 'production', checkpoint: { ...checkpoint, blockNumber: '42' } },
};
function rpcClient(overrides: Partial<PublicClient> = {}) {
  const pin = sdkDeployment.contracts.Agreement!.proxy!;
  return {
    getBlockNumber: vi.fn(async () => 45n),
    getChainId: vi.fn(async () => 100),
    getBlock: vi.fn(async () => ({ hash: checkpoint.blockHash })),
    getCode: vi.fn(async () => '0x1234'),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => ({
      kernel: pin.kernel, appId: pin.appId, getApp: pin.implementation,
    })[functionName]),
    ...overrides,
  } as unknown as PublicClient;
}

it('verifies SDK chain and contract pins before binding the app profile', async () => {
  const client = rpcClient();
  const binding = await bindApprovedDeployment(manifest, rpc, client);
  expect(binding.profile.contracts.agreement).toBe(syntheticAddresses.spender);
  expect(binding.profile.identityRegistry).toBe(syntheticAddresses.registry);
  expect(client.getBlock).toHaveBeenCalledWith({ blockNumber: 42n });
  expect(client.getCode).toHaveBeenCalledWith({ address: syntheticAddresses.honey, blockNumber: 45n });
  expect(client.readContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: 'getApp' }));
});

it('refuses missing pins, a mismatched chain, changed checkpoint, and changed proxy', async () => {
  const invalid = { ...manifest, deployment: { ...manifest.deployment, contracts: {} } };
  const unused = rpcClient();
  await expect(bindApprovedDeployment(invalid, rpc, unused)).rejects.toThrow();
  expect(unused.getBlockNumber).not.toHaveBeenCalled();
  await expect(bindApprovedDeployment(manifest, rpc, rpcClient({ getChainId: async () => 10200 }))).rejects.toThrow(/chain ID mismatch/);
  const changedHash = async () => ({ hash: '0x' + 'ff'.repeat(32) });
  await expect(bindApprovedDeployment(manifest, rpc, rpcClient({ getBlock: changedHash as PublicClient['getBlock'] }))).rejects.toThrow(/checkpoint hash mismatch/);
  const changedProxy = (async () => syntheticAddresses.honey) as PublicClient['readContract'];
  await expect(bindApprovedDeployment(manifest, rpc, rpcClient({ readContract: changedProxy }))).rejects.toThrow(/Proxy binding mismatch/);
});

it('offers verified community sessions while refusing production transaction requests', async () => {
  const binding = await bindApprovedDeployment(manifest, rpc, rpcClient());
  const run = async () => ({});
  const dataDir = mkdtempSync(join(scratchRoot(), 'approved-deployment-'));
  const server = webServer(binding.profile, run, 'profile', 20000, { ...binding, run }, { dataDir });
  const base = await listen(server, 0);
  try {
    const ask = (path: string, body?: unknown) => fetch(base + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-honey-read': '1', origin: base, 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    expect(await (await ask('networks')).json()).toMatchObject({ selected: 'deployment', communityWrites: true });
    expect(await (await ask('wallet-binding')).json()).toMatchObject({ chainId: 100, checkpoint: { blockNumber: 42 } });
    expect((await ask('auth/challenge', { address: syntheticAddresses.registry })).status).toBe(200);
    for (const [path, body] of [['signing-binding'], ['signing-check', {}], ['preview/proposal-create', {}]] as const) {
      const response = await ask(path, body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { message: 'On-chain wallet actions are unavailable for this deployment.' } });
    }
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('fails startup with a clear message for incomplete or invalid deployment configuration', () => {
  const args = ['bin/honey-web.mjs', '--manifest', 'missing-synthetic-manifest.json'];
  const partial = spawnSync(process.execPath, args, { encoding: 'utf8' });
  expect(partial.status).toBe(1);
  expect(partial.stderr).toContain('Writes require both a deployment manifest and an RPC URL.');
  const invalid = spawnSync(process.execPath, [...args, '--rpc-url', rpc], { encoding: 'utf8' });
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain('Deployment verification failed. Writes are disabled.');
  expect(invalid.stderr).not.toContain(rpc);
});

it('serves reads and pauses writes through upstream failures, then recovers without leaking endpoints', async () => {
  const dataDir = mkdtempSync(join(scratchRoot(), 'retry-deployment-'));
  const endpoint = rpc + '/fixture-rpc-key';
  let failing = true;
  const upstream = vi.fn(async () => {
    if (failing) throw Error('RPC quota exceeded at ' + endpoint);
    return 45n;
  });
  const candidate = prepareApprovedDeployment(manifest, endpoint, rpcClient({ getBlockNumber: upstream }));
  const run = async () => ({ rows: [] });
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers();
  const server = webServer(candidate.profile, run, 'profile', 20000, { ...candidate, run }, { dataDir });
  const request = (path: string, method = 'GET', body?: object) => inProcessRequest(server, path, method, {
    'x-honey-read': '1', origin: fixtureOrigin, 'content-type': 'application/json',
  }, body && Buffer.from(JSON.stringify(body)));
  try {
    server.emit('listening');
    await vi.advanceTimersByTimeAsync(0);
    expect((await request('/')).status).toBe(200);
    expect((await request('/api/proposals/21')).status).toBe(200);
    expect(JSON.parse((await request('/api/networks')).body.toString())).toMatchObject({
      selected: 'deployment', communityWrites: false, verificationPaused: true,
    });
    const auth = () => request('/api/auth/challenge', 'POST', { address: syntheticAddresses.registry });
    const paused = await auth();
    expect(paused.status).toBe(503);
    expect(paused.body.toString()).toContain('Requests are paused until the configured deployment verifies.');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(upstream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(stdout.mock.calls).toEqual([['Honey deployment verification paused.']]);
    failing = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(upstream).toHaveBeenCalledTimes(3);
    expect(JSON.parse((await request('/api/networks')).body.toString())).toMatchObject({ communityWrites: true });
    expect((await auth()).status).toBe(200);

    const requestRpc = countedFetch(candidate.metrics.count, async () => { throw Error(endpoint); });
    await expect(requestRpc(endpoint, { body: JSON.stringify([
      { method: 'eth_call' }, { method: 'eth_getLogs' }, { method: 'eth_call' }, { method: endpoint },
    ]) })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(419_999);
    expect(stdout.mock.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(stdout.mock.calls).toEqual([
      ['Honey deployment verification paused.'],
      ['Honey deployment verified.'],
      ['Honey RPC calls (process totals) {"eth_call":2,"eth_getLogs":1}'],
    ]);
    expect(stderr).not.toHaveBeenCalled();
    expect(upstream).toHaveBeenCalledTimes(3);
  } finally {
    server.emit('close');
    vi.useRealTimers();
    stdout.mockRestore();
    stderr.mockRestore();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
