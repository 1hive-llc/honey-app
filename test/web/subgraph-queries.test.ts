import { afterEach, describe, expect, it, vi } from 'vitest';

const readIndexedCases = vi.hoisted(() => vi.fn());
const readIndexedSupport = vi.hoisted(() => vi.fn());

vi.mock('@1hive/honey-sdk/web/subgraph', async () => {
  const actual = await vi.importActual<typeof import('@1hive/honey-sdk/web/subgraph')>('@1hive/honey-sdk/web/subgraph');
  return { ...actual, indexedCaseCandidates: readIndexedCases, indexedSupport: readIndexedSupport };
});

import { query } from '../../src/web/queries.js';
import { actor, block, fixture, profile } from './fixture.js';

const testProfile = { ...profile, source: 'chain' as const, subgraph: 'https://example.invalid/subgraph' };

afterEach(() => {
  readIndexedCases.mockReset();
  readIndexedSupport.mockReset();
});

type CasePage = { indexBlock: string | null; rows: { id: string; state: string }[] };

describe('subgraph cold-load quick wins', () => {
  it('routes /api/cases and /api/cases?include=resolved through indexedCaseCandidates with includeResolved', async () => {
    const deps = fixture({ resolved: true });
    const canonical = vi.fn(async () => true);
    const readSpy = vi.spyOn(deps.client, 'readContract');
    readIndexedCases.mockResolvedValue({
      items: [{ kind: 'proposals', id: '21', title: 'Orchard maintenance grant', state: 'Unknown' }],
      indexBlock: String(block),
      hasNext: false,
      scanned: 1,
      unknown: 0,
      indexingErrors: false,
    });

    const active = (await query(testProfile, { op: 'list', area: 'cases', page: 1 }, { ...deps, canonical })) as CasePage;
    expect(readIndexedCases).toHaveBeenLastCalledWith(
      testProfile.subgraph, block, expect.any(Object), 1, expect.any(Function), 0n, canonical, { includeResolved: false },
    );
    expect(active.indexBlock).toBe(String(block));
    expect(active.rows).toEqual([]);

    const all = (await query(testProfile, { op: 'list', area: 'cases', page: 1, includeResolved: true }, { ...deps, canonical })) as CasePage;
    expect(readIndexedCases).toHaveBeenLastCalledWith(
      testProfile.subgraph, block, expect.any(Object), 1, expect.any(Function), 0n, canonical, { includeResolved: true },
    );
    expect(all.indexBlock).toBe(String(block));
    expect(all.rows).toEqual([expect.objectContaining({ id: '21', state: 'Resolved' })]);
    expect(readSpy.mock.calls.some(([req]) => req.functionName === 'proposalCounter')).toBe(false);
  });

  it('routes keeper-cases through indexedCaseCandidates with includeResolved: true', async () => {
    const deps = fixture({ resolved: true });
    const canonical = vi.fn(async () => true);
    const origRead = deps.client.readContract.bind(deps.client);
    const readSpy = vi.spyOn(deps.client, 'readContract').mockImplementation(async (req) => {
      if (req.functionName === 'currentRuling') return [1n, false, false] as never;
      if (req.functionName === 'getCoherentCount') return 1n as never;
      return origRead(req);
    });
    readIndexedCases.mockResolvedValue({
      items: [{ kind: 'proposals', id: '21', title: 'Orchard maintenance grant', state: 'Unknown' }],
      indexBlock: String(block),
      hasNext: false,
      scanned: 1,
      unknown: 0,
      indexingErrors: false,
    });

    const result = (await query(testProfile, { op: 'keeper-cases', account: actor, page: 1 }, { ...deps, canonical })) as CasePage;
    expect(readIndexedCases).toHaveBeenCalledWith(
      testProfile.subgraph, block, expect.any(Object), 1, expect.any(Function), 0n, canonical, { includeResolved: true },
    );
    expect(result.indexBlock).toBe(String(block));
    expect(result.rows).toEqual([expect.objectContaining({ id: '21', state: 'Resolved' })]);
    expect(readSpy.mock.calls.some(([req]) => req.functionName === 'proposalCounter')).toBe(false);
  });

  it('falls back cleanly to RPC candidate discovery when indexedCaseCandidates returns null', async () => {
    const deps = fixture({ resolved: true });
    const origRead = deps.client.readContract.bind(deps.client);
    const readSpy = vi.spyOn(deps.client, 'readContract').mockImplementation(async (req) => {
      if (req.functionName === 'proposalCounter') return 22n as never;
      if (req.functionName === 'currentRuling') return [1n, false, false] as never;
      if (req.functionName === 'getCoherentCount') return 1n as never;
      return origRead(req);
    });
    readIndexedCases.mockResolvedValue(null);

    const resolved = (await query(testProfile, { op: 'list', area: 'cases', page: 1, includeResolved: true }, deps)) as CasePage;
    expect(resolved.indexBlock).toBeNull();
    expect(readSpy.mock.calls.some(([req]) => req.functionName === 'proposalCounter')).toBe(true);

    readSpy.mockClear();
    const keeper = (await query(testProfile, { op: 'keeper-cases', account: actor, page: 1 }, deps)) as CasePage;
    expect(keeper.indexBlock).toBeNull();
    expect(readSpy.mock.calls.some(([req]) => req.functionName === 'proposalCounter')).toBe(true);
  });

  it('uses indexedSupport for support-summary and falls back to readAccountSupport on null', async () => {
    const deps = fixture();
    const canonical = vi.fn(async () => true);
    const readSpy = vi.spyOn(deps.client, 'readContract');
    readIndexedSupport.mockResolvedValue({
      totalStakeRaw: '7000000000000000000',
      proposals: [{ proposalId: '21', stakeRaw: '7000000000000000000' }],
    });

    const indexed = await query(testProfile, { op: 'support-summary', account: actor, indexFloor: '123' }, { ...deps, canonical });
    expect(readIndexedSupport).toHaveBeenCalledWith(
      testProfile.subgraph, actor, block, expect.any(Object), expect.any(Function), 123n, canonical,
    );
    expect(indexed).toMatchObject({
      totalStakeRaw: '7000000000000000000',
      unallocatedRaw: '73000000000000000000',
      proposals: [{ proposalId: '21', stakeRaw: '7000000000000000000' }],
      block: String(block),
    });
    expect(readSpy.mock.calls.some(([req]) => req.functionName === 'getTotalVoterStake' || req.functionName === 'getVoterStakedProposals')).toBe(false);

    readSpy.mockClear();
    readIndexedSupport.mockResolvedValue(null);
    const fallback = await query(testProfile, { op: 'support-summary', account: actor }, deps);
    expect(fallback).toMatchObject({
      totalStakeRaw: '7000000000000000000',
      unallocatedRaw: '73000000000000000000',
      block: String(block),
    });
    expect(readSpy.mock.calls.some(([req]) => req.functionName === 'getTotalVoterStake')).toBe(true);
    expect(readSpy.mock.calls.some(([req]) => req.functionName === 'getVoterStakedProposals')).toBe(true);
  });
});
