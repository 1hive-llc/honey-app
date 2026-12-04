import { describe, expect, it, vi } from 'vitest';
import { query } from '../../src/web/queries.js';
import { actor, fixture, profile } from './fixture.js';

describe('own challenge reads', () => {
  it('retries one failed upstream scan at the same block and fails closed after two failures', async () => {
    const base = fixture();
    const calls: bigint[] = [];
    const client = { ...base.client, readContract: async <T>(req: Parameters<typeof base.client.readContract>[0]): Promise<T> => {
      if (req.functionName === 'getInitializationBlock') { calls.push(req.blockNumber!); return req.blockNumber as T; }
      return base.client.readContract<T>(req);
    } };
    const scan = vi.fn().mockRejectedValueOnce(Error('temporary RPC failure')).mockResolvedValue([]);
    const deps = { ...base, client, accountChallenges: scan };
    const p = { ...profile, subgraph: undefined };
    const result = await query(p, {op:'own-challenges',account:actor}, deps);
    expect(result).toMatchObject({rows:[], complete:true});
    expect(scan).toHaveBeenCalledTimes(2);
    expect(scan.mock.calls[0]).toEqual(scan.mock.calls[1]);
    expect(calls).toHaveLength(1);
    scan.mockReset().mockRejectedValue(Error('still unavailable'));
    await expect(query(p, {op:'own-challenges',account:actor}, deps)).rejects.toThrow('still unavailable');
    expect(scan).toHaveBeenCalledTimes(2);
  });
  it('retries a transient pinned contract read without changing the observed block', async () => {
    const base = fixture();
    const seen: bigint[] = [];
    const client = { ...base.client, readContract: async <T>(req: Parameters<typeof base.client.readContract>[0]): Promise<T> => {
      if (req.functionName === 'getInitializationBlock') {
        seen.push(req.blockNumber!);
        if (seen.length === 1) throw Error('temporary RPC failure');
        return req.blockNumber as T;
      }
      return base.client.readContract<T>(req);
    } };
    const result = await query({ ...profile, subgraph: undefined }, {op:'own-challenges',account:actor}, { ...base, client, accountChallenges: async () => [] });
    expect(result).toMatchObject({rows:[], complete:true});
    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual(seen[1]);
  });
});
