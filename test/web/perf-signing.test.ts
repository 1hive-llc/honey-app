import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';

const checkWebIntentMock = vi.hoisted(() => vi.fn());
const checkWebReceiptMock = vi.hoisted(() => vi.fn());

vi.mock('@1hive/honey-sdk/web/shared-policy', async () => {
  const actual = await vi.importActual<typeof import('@1hive/honey-sdk/web/shared-policy')>('@1hive/honey-sdk/web/shared-policy');
  return { ...actual, checkWebIntent: checkWebIntentMock, checkWebReceipt: checkWebReceiptMock };
});

import { scopedRpcClient } from '../../src/web/rpc-request-cache.js';
import { listen, webServer } from '../../src/web/server.js';
import { profile } from './fixture.js';

const account = '0x1111111111111111111111111111111111111111';
const target = '0x2222222222222222222222222222222222222222';
const blockHashA = '0x' + 'aa'.repeat(32);
const blockHashB = '0x' + 'bb'.repeat(32);
const txHash = '0x' + 'cc'.repeat(32);

afterEach(() => {
  checkWebIntentMock.mockReset();
  checkWebReceiptMock.mockReset();
});

it('deduplicates immutable and block-pinned RPC calls without caching latest or non-checkpoint headers', async () => {
  const calls: string[] = [];
  let failOnce = true;
  const underlying = {
    request: vi.fn(async ({ method, params }: { method: string; params?: unknown[] }) => {
      calls.push(`${method}:${JSON.stringify(params ?? [])}`);
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_getBlockByNumber') {
        const tag = String(params?.[0]);
        return { number: tag === 'latest' ? '0x20' : tag, hash: tag === 'latest' ? blockHashB : blockHashA };
      }
      if (method === 'eth_call') {
        if (failOnce && params?.[1] === '0x10') { failOnce = false; throw new Error('boom'); }
        return '0x01';
      }
      if (method === 'eth_simulateV1') return [{ calls: [] }];
      return null;
    }),
  } as unknown as PublicClient;

  const scoped = scopedRpcClient(underlying, [5n]);
  expect(await Promise.all([scoped.request({ method: 'eth_chainId' }), scoped.request({ method: 'eth_chainId' })])).toEqual(['0x64', '0x64']);
  expect(calls.filter(c => c.startsWith('eth_chainId:'))).toHaveLength(1);

  await scoped.request({ method: 'eth_getBlockByNumber', params: ['0x5', false] });
  await scoped.request({ method: 'eth_getBlockByNumber', params: ['0x5', false] });
  expect(calls.filter(c => c.startsWith('eth_getBlockByNumber:["0x5",false]'))).toHaveLength(1);

  await scoped.request({ method: 'eth_getBlockByNumber', params: ['latest', false] });
  await scoped.request({ method: 'eth_getBlockByNumber', params: ['latest', false] });
  expect(calls.filter(c => c.startsWith('eth_getBlockByNumber:["latest",false]'))).toHaveLength(2);

  await scoped.request({ method: 'eth_getBlockByNumber', params: ['0x20', false] });
  await scoped.request({ method: 'eth_getBlockByNumber', params: ['0x20', false] });
  expect(calls.filter(c => c.startsWith('eth_getBlockByNumber:["0x20",false]'))).toHaveLength(2);

  await expect(scoped.request({ method: 'eth_call', params: [{ to: target, data: '0x' }, '0x10'] } as never)).rejects.toThrow('boom');
  expect(await scoped.request({ method: 'eth_call', params: [{ to: target, data: '0x' }, '0x10'] } as never)).toBe('0x01');
  expect(await scoped.request({ method: 'eth_call', params: [{ to: target, data: '0x' }, '0x10'] } as never)).toBe('0x01');
  expect(calls.filter(c => c.startsWith('eth_call:'))).toHaveLength(2);

  await Promise.all([
    scoped.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [] }, '0x10'] } as never),
    scoped.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [] }, '0x10'] } as never),
  ]);
  expect(calls.filter(c => c.startsWith('eth_simulateV1:'))).toHaveLength(1);
});

it('serves ETag/304 for static modules, immutable fonts, and keeps no-store on index.html', async () => {
  const server = webServer(profile, async () => ({}), 'fixture');
  const url = await listen(server, 0);
  try {
    const html = await fetch(`${url}/`);
    expect(html.status).toBe(200);
    expect(html.headers.get('cache-control')).toBe('no-store');

    const js1 = await fetch(`${url}/app.js`);
    expect(js1.status).toBe(200);
    const etag = js1.headers.get('etag');
    expect(etag).toMatch(/^"[a-f0-9]{16}"$/);
    expect(js1.headers.get('cache-control')).toBe('no-cache');

    const js2 = await fetch(`${url}/app.js`, { headers: { 'if-none-match': etag! } });
    expect(js2.status).toBe(304);
    expect(await js2.text()).toBe('');

    const font = await fetch(`${url}/fonts/inter-latin-wght-normal.woff2`);
    expect(font.status).toBe(200);
    expect(font.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
  } finally {
    server.close();
  }
});

it('reuses verified signing-check only while the live tip blockHash matches and clears on receipt', async () => {
  let tipHash = blockHashA;
  const client = {
    getBlock: vi.fn(async () => ({ hash: tipHash, number: 10n })),
  };
  const binding = {
    client: client as never,
    deployment: { label: 'test-dao', chainId: profile.chainId, checkpoint: { blockNumber: 5n, blockHash: blockHashA }, contracts: {} } as never,
  };
  checkWebIntentMock.mockImplementation(async () => ({
    deployment: 'test-dao',
    from: account,
    to: target,
    data: '0x01',
    value: '0',
    contract: 'ConvictionVoting',
    method: 'stakeToProposal',
    simulation: { blockNumber: '10', blockHash: tipHash, gas: '100000', status: 'success' },
  }));
  checkWebReceiptMock.mockResolvedValue({ status: 'success', hash: txHash, blockNumber: '11' });

  const server = webServer(
    profile,
    async () => { throw Error('unused'); },
    'profile',
    5000,
    { profile, run: async () => { throw Error('unused'); }, verifiedBinding: binding },
    { checkCacheTtlMs: 6_000 },
  );
  const url = await listen(server, 0);
  const post = (path: string, body: unknown) => fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-honey-read': '1', origin: url },
    body: JSON.stringify(body),
  });
  const intent = { kind: 'conviction.stake', proposalId: '3', amount: '1000000000000000000' };
  try {
    expect((await post('/api/signing-check', { from: account, intent })).status).toBe(200);
    expect(checkWebIntentMock).toHaveBeenCalledTimes(1);

    // Same live tip hash -> cache hit, no duplicate checkWebIntent
    expect((await post('/api/signing-check', { from: account, intent })).status).toBe(200);
    expect(checkWebIntentMock).toHaveBeenCalledTimes(1);

    // Tip moved -> must re-run checkWebIntent
    tipHash = blockHashB;
    expect((await post('/api/signing-check', { from: account, intent })).status).toBe(200);
    expect(checkWebIntentMock).toHaveBeenCalledTimes(2);

    // Receipt clears cached signing-check even on same tip hash
    expect((await post('/api/signing-receipt', { from: account, intent, hash: txHash })).status).toBe(200);
    expect((await post('/api/signing-check', { from: account, intent })).status).toBe(200);
    expect(checkWebIntentMock).toHaveBeenCalledTimes(3);
  } finally {
    server.close();
  }
});

it('preloads ES modules in index.html', () => {
  const html = readFileSync('src/web/app/index.html', 'utf8');
  expect(html).toContain('<link rel="modulepreload" href="/wiki-render.js" />');
  expect(html).toContain('<link rel="modulepreload" href="/wallet.js" />');
  expect(html).toContain('<link rel="modulepreload" href="/identity.js" />');
});
