import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';

const readVerified = vi.hoisted(() => vi.fn());
const readIndexStatus = vi.hoisted(() => vi.fn());

vi.mock('@1hive/honey-sdk/verified-human', () => ({ verifiedHuman: readVerified }));
vi.mock('@1hive/honey-sdk/web/subgraph', async () => {
  const actual = await vi.importActual<typeof import('@1hive/honey-sdk/web/subgraph')>('@1hive/honey-sdk/web/subgraph');
  return { ...actual, indexStatus: readIndexStatus };
});

import { ChainStandingSource } from '../../src/web/standing.js';
import { listen, webServer } from '../../src/web/server.js';
import { profile } from './fixture.js';

const account = '0x0000000000000000000000000000000000000001';
const registry = '0x0000000000000000000000000000000000000002';

afterEach(() => {
  vi.useRealTimers();
  readVerified.mockReset();
  readIndexStatus.mockReset();
});

it('honors an opt-in standing cache TTL while keeping the default 5s TTL', async () => {
  vi.useFakeTimers();
  readVerified.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const longLived = new ChainStandingSource('http://127.0.0.1:8545', registry, 100, undefined, 30_000);
  expect(await longLived.attested(account)).toBe(true);
  vi.advanceTimersByTime(10_000);
  expect(await longLived.attested(account)).toBe(true);
  expect(readVerified).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(20_001);
  expect(await longLived.attested(account)).toBe(false);
  expect(readVerified).toHaveBeenCalledTimes(2);
});

it('coalesces and caches /api/index-status only when indexStatusCacheTtlMs is set', async () => {
  const testProfile = { ...profile, subgraph: 'https://example.invalid/subgraph' };
  const client = {
    getBlockNumber: vi.fn(async () => 123n),
    getBlock: vi.fn(async () => ({ hash: '0x' + 'aa'.repeat(32) })),
  };
  const binding = {
    client: client as never,
    deployment: { label: 'test-dao', chainId: testProfile.chainId, checkpoint: { blockNumber: 123n, blockHash: '0x' + 'aa'.repeat(32) }, contracts: {} } as never,
  };
  readIndexStatus.mockImplementation(async () => {
    await new Promise(resolve => setTimeout(resolve, 25));
    return { lagSeconds: 2, errors: false };
  });

  const cachedServer = webServer(
    testProfile,
    async () => { throw Error('unused'); },
    'profile',
    5000,
    { profile: testProfile, run: async () => { throw Error('unused'); }, verifiedBinding: binding },
    { indexStatusCacheTtlMs: 10_000 },
  );
  const cachedUrl = await listen(cachedServer, 0);
  try {
    const [a, b] = await Promise.all([
      fetch(`${cachedUrl}/api/index-status`, { headers: { 'x-honey-read': '1' } }).then(r => r.json()),
      fetch(`${cachedUrl}/api/index-status`, { headers: { 'x-honey-read': '1' } }).then(r => r.json()),
    ]);
    const c = await fetch(`${cachedUrl}/api/index-status`, { headers: { 'x-honey-read': '1' } }).then(r => r.json());
    expect([a, b, c]).toEqual([
      { status: { lagSeconds: 2, errors: false } },
      { status: { lagSeconds: 2, errors: false } },
      { status: { lagSeconds: 2, errors: false } },
    ]);
    expect(readIndexStatus).toHaveBeenCalledTimes(1);
  } finally {
    cachedServer.close();
  }

  readIndexStatus.mockClear();
  const uncachedServer = webServer(
    testProfile,
    async () => { throw Error('unused'); },
    'profile',
    5000,
    { profile: testProfile, run: async () => { throw Error('unused'); }, verifiedBinding: binding },
  );
  const uncachedUrl = await listen(uncachedServer, 0);
  try {
    await Promise.all([
      fetch(`${uncachedUrl}/api/index-status`, { headers: { 'x-honey-read': '1' } }).then(r => r.json()),
      fetch(`${uncachedUrl}/api/index-status`, { headers: { 'x-honey-read': '1' } }).then(r => r.json()),
    ]);
    await fetch(`${uncachedUrl}/api/index-status`, { headers: { 'x-honey-read': '1' } }).then(r => r.json());
    expect(readIndexStatus).toHaveBeenCalledTimes(3);
  } finally {
    uncachedServer.close();
  }
});

it('keeps the .skeleton fallback marker alongside loading indicator markup', () => {
  const html = readFileSync('src/web/app/index.html', 'utf8');
  const appJs = readFileSync('src/web/app/app.js', 'utf8');
  expect(html).toContain('class="skeleton loading-shell loading-feed"');
  expect(html).toContain('role="status"');
  expect(html).toContain('loading-spinner');
  expect(appJs).toContain('class="skeleton loading-shell loading-feed"');
  expect(appJs).toContain('class="skeleton loading-shell loading-item"');
  expect(appJs).toContain('loading-spinner');
});
