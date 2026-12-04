import { afterEach, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { verifiedHuman } from '@1hive/honey-sdk/verified-human';

const human = '0x0000000000000000000000000000000000000001';
const registry = '0x0000000000000000000000000000000000000002';
afterEach(() => vi.restoreAllMocks());
it('reads verification at a single latest block from the bound registry', async () => {
  const readContract = vi.fn().mockResolvedValue(true);
  const client = { getChainId: vi.fn().mockResolvedValue(100), getBlock: vi.fn().mockResolvedValue({number: 42n, timestamp: BigInt(Math.floor(Date.now()/1000))}), readContract } as unknown as PublicClient;
  expect(await verifiedHuman(client, registry, human, 100)).toBe(true);
  expect(readContract).toHaveBeenCalledWith(expect.objectContaining({address: registry, functionName:'isVerified', args:[human], blockNumber:42n}));
});
it('refuses the wrong chain and propagates failed registry reads', async () => {
  const readContract = vi.fn().mockRejectedValue(new Error('offline'));
  const client = {getChainId:vi.fn().mockResolvedValueOnce(1).mockResolvedValue(100), getBlock:vi.fn().mockResolvedValue({number:42n, timestamp:BigInt(Math.floor(Date.now()/1000))}), readContract} as unknown as PublicClient;
  await expect(verifiedHuman(client, registry, human, 100)).rejects.toThrow('Wrong chain');
  expect(readContract).not.toHaveBeenCalled();
  await expect(verifiedHuman(client, registry, human, 100)).rejects.toThrow('offline');
});

it('refuses a stale or future Gnosis block', async () => {
  const now=BigInt(Math.floor(Date.now()/1000));
  const readContract=vi.fn();
  const client={getChainId:vi.fn().mockResolvedValue(100),getBlock:vi.fn().mockResolvedValueOnce({number:42n,timestamp:now-301n}).mockResolvedValueOnce({number:43n,timestamp:now+61n}),readContract} as unknown as PublicClient;
  await expect(verifiedHuman(client,registry,human,100)).rejects.toThrow('stale');
  await expect(verifiedHuman(client,registry,human,100)).rejects.toThrow('stale');
  expect(readContract).not.toHaveBeenCalled();
});
