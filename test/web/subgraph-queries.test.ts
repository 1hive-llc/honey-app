import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { encodeEventTopics, encodeFunctionResult, type Address, type Hex } from 'viem';
import { readPartyEvidence } from '@1hive/honey-sdk/web/jury';
import { keeperRewardEvent, keeperTransferEvent } from '@1hive/honey-sdk/web/keeper';
import { ONEHIVE, TOKENS } from '@1hive/honey-sdk/onehive/addresses';
import { coreAbi } from '@1hive/honey-sdk/kleros-abis';

const readIndexedCases = vi.hoisted(() => vi.fn());
const readIndexedSupport = vi.hoisted(() => vi.fn());

vi.mock('@1hive/honey-sdk/web/subgraph', async () => {
  const actual = await vi.importActual<typeof import('@1hive/honey-sdk/web/subgraph')>('@1hive/honey-sdk/web/subgraph');
  return { ...actual, indexedCaseCandidates: readIndexedCases, indexedSupport: readIndexedSupport };
});

import { parseProfile } from '../../src/web/profile.js';
import { liveDependencies, query } from '../../src/web/queries.js';
import { actor, adapter, block, core, dispute, fixture, profile } from './fixture.js';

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

async function startJsonServer(handler: (body: any) => unknown) {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const payload = Array.isArray(parsed)
        ? parsed.map(item => ({ jsonrpc: '2.0', id: item.id, result: handler(item) }))
        : typeof parsed?.jsonrpc === 'string'
          ? { jsonrpc: '2.0', id: parsed.id, result: handler(parsed) }
          : handler(parsed);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

describe('subgraph v0.2.0 court evidence, court history, and decision challenges', () => {
  const fixtureKit = '0x4444000000000000000000000000000000004444' as Address;
  const fixtureModule = '0x5555000000000000000000000000000000005555' as Address;
  const deployment = {
    convictionVoting: ONEHIVE.CONVICTION_VOTING,
    decisionVoting: ONEHIVE.DISPUTABLE_VOTING,
    agreement: ONEHIVE.AGREEMENT,
    honey: TOKENS.HNY,
  };

  it('serves DecisionVoting cases returned by indexedCaseCandidates', async () => {
    const deps = fixture({ resolved: true });
    const origRead = deps.client.readContract.bind(deps.client);
    vi.spyOn(deps.client, 'readContract').mockImplementation(async req => {
      if (req.functionName === 'getAction' && req.args?.[0] === 81n) {
        return [ONEHIVE.DISPUTABLE_VOTING, 0n, 7n, 1n, actor, false, '0x', 7n, false] as never;
      }
      if (req.functionName === 'getChallenge' && req.args?.[0] === 7n) {
        return [81n, actor, 123n, '0x', 0n, 3, true, true, dispute, 3n] as never;
      }
      return origRead(req);
    });
    const canonical = vi.fn(async () => true);
    readIndexedCases.mockResolvedValue({
      items: [{ kind: 'votes', id: '0', title: '', state: 'Unknown' }],
      indexBlock: String(block),
      hasNext: false,
      scanned: 1,
      unknown: 0,
      indexingErrors: false,
    });

    const result = (await query(testProfile, { op: 'list', area: 'cases', page: 1, includeResolved: true }, { ...deps, canonical })) as { indexBlock: string | null; rows: { kind: string; id: string; state: string }[] };
    expect(result.indexBlock).toBe(String(block));
    expect(result.rows).toEqual([expect.objectContaining({ kind: 'votes', id: '0', state: 'Resolved' })]);
  });

  it('reads indexed party evidence past 10,000 blocks and appends a bounded RPC tail when lagging', async () => {
    const startBlock = 1_000n;
    const indexBlock = 120_000n;
    const headBlock = 120_004n;
    const tx1 = ('0x' + '11'.repeat(32)) as Hex;
    const tx2 = ('0x' + '22'.repeat(32)) as Hex;
    const hashFor = (n: bigint): Hex => ('0x' + n.toString(16).padStart(64, '0')) as Hex;

    const rpc = await startJsonServer(({ method, params }: { method: string; params?: unknown[] }) => {
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_getBlockByNumber') {
        const num = BigInt(String(params?.[0]));
        return { number: `0x${num.toString(16)}`, hash: hashFor(num), parentHash: '0x' + '00'.repeat(32), timestamp: '0x6553f100' };
      }
      throw Error(`Unexpected RPC method: ${method}`);
    });
    const subgraph = await startJsonServer(() => ({
      data: {
        _meta: { block: { number: Number(indexBlock), hash: hashFor(indexBlock) }, hasIndexingErrors: false },
        deployment,
        courtEvidences: [{
          id: `${tx1}-2`,
          submitter: actor,
          evidence: '0x68747470733a2f2f696e64657865642e6578616d706c65',
          blockNumber: '50000',
          logIndex: '2',
          timestamp: '1700000100',
        }],
      },
    }));

    try {
      const scanSpy = vi.fn(async (filter: { fromBlock: bigint; toBlock: bigint }) => {
        expect(filter.fromBlock).toBe(indexBlock + 1n);
        expect(filter.toBlock).toBe(headBlock);
        return [{
          args: { submitter: actor, evidence: '0x68747470733a2f2f7461696c2e6578616d706c65' as Hex },
          transactionHash: tx2,
          blockNumber: headBlock,
        }];
      });
      const p = {
        ...parseProfile({
          HONEY_WEB_CHAIN_ID: '100',
          GNOSIS_RPC_URL: rpc.url,
          HONEY_SUBGRAPH_URL: subgraph.url,
          ONEHIVE_CONVICTION_VOTING: ONEHIVE.CONVICTION_VOTING,
          ONEHIVE_DISPUTABLE_VOTING: ONEHIVE.DISPUTABLE_VOTING,
          ONEHIVE_AGREEMENT: ONEHIVE.AGREEMENT,
          HONEY_WEB_ADAPTER: adapter,
          HONEY_WEB_ADAPTER_FROM_BLOCK: String(startBlock),
          HONEY_WEB_STAKE_COURT_ID: '1',
          HONEY_WEB_STAKE_CORE: core,
          HONEY_WEB_HONEY_TOKEN: TOKENS.HNY,
        }),
        evidenceFromBlock: String(startBlock),
      };
      const deps = liveDependencies(p, { scan: scanSpy as never });
      const evidence = await readPartyEvidence(p, deps.jury!, adapter, 1n, headBlock);
      expect(scanSpy).toHaveBeenCalledTimes(1);
      expect(evidence).toEqual({
        status: 'complete',
        items: [
          { submitter: actor, uri: 'https://indexed.example', transactionHash: tx1, block: '50000' },
          { submitter: actor, uri: 'https://tail.example', transactionHash: tx2, block: String(headBlock) },
        ],
      });
    } finally {
      await Promise.all([rpc.close(), subgraph.close()]);
    }
  });

  it('serves keeperHistory periods, vote reasons, and receipt-verified rewards from indexedCourtHistory past 50,000 blocks', async () => {
    const startBlock = 1_000n;
    const rewardBlock = 95_000n;
    const headBlock = 120_000n;
    const rewardTx = ('0x' + 'aa'.repeat(32)) as Hex;
    const hashFor = (n: bigint): Hex => ('0x' + n.toString(16).padStart(64, '0')) as Hex;
    let ethCalls = 0;

    const rpc = await startJsonServer(({ method, params }: { method: string; params?: unknown[] }) => {
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_getBlockByNumber') {
        const num = BigInt(String(params?.[0]));
        return { number: `0x${num.toString(16)}`, hash: hashFor(num), parentHash: '0x' + '00'.repeat(32), timestamp: '0x6553f100' };
      }
      if (method === 'eth_call') {
        ethCalls++;
        return encodeFunctionResult({ abi: coreAbi, functionName: 'sortitionModule', result: fixtureModule });
      }
      if (method === 'eth_getTransactionReceipt') {
        return {
          status: '0x1',
          blockNumber: `0x${rewardBlock.toString(16)}`,
          blockHash: hashFor(rewardBlock),
          transactionHash: rewardTx,
          logs: [{
            address: TOKENS.HNY,
            logIndex: '0x4',
            topics: encodeEventTopics({ abi: [keeperTransferEvent], eventName: 'Transfer', args: { from: core, to: actor } }),
            data: `0x${(25n).toString(16).padStart(64, '0')}`,
          }],
        };
      }
      throw Error(`Unexpected RPC method: ${method}`);
    });

    const subgraph = await startJsonServer(() => ({
      data: {
        _meta: { block: { number: Number(headBlock), hash: hashFor(headBlock) }, hasIndexingErrors: false },
        deployment,
        courtPeriodChanges: [
          { period: 2, blockNumber: '60000', logIndex: '1', timestamp: '1700000200' },
          { period: 4, blockNumber: '90000', logIndex: '2', timestamp: '1700000400' },
        ],
        courtVotes: [
          { voteIds: ['0'], choice: '1', justification: 'Covenant alignment', blockNumber: '70000', logIndex: '3', timestamp: '1700000300' },
        ],
        courtRewardPenalties: [
          { id: `${rewardTx}-5`, juror: actor, amountPnk: '25', amountFee: '10', feeToken: TOKENS.HNY, blockNumber: String(rewardBlock), logIndex: '5', timestamp: '1700000500' },
        ],
      },
    }));

    try {
      const scanSpy = vi.fn(async () => []);
      const p = {
        ...parseProfile({
          HONEY_WEB_CHAIN_ID: '100',
          GNOSIS_RPC_URL: rpc.url,
          HONEY_SUBGRAPH_URL: subgraph.url,
          ONEHIVE_CONVICTION_VOTING: ONEHIVE.CONVICTION_VOTING,
          ONEHIVE_DISPUTABLE_VOTING: ONEHIVE.DISPUTABLE_VOTING,
          ONEHIVE_AGREEMENT: ONEHIVE.AGREEMENT,
          HONEY_WEB_ADAPTER: adapter,
          HONEY_WEB_ADAPTER_FROM_BLOCK: String(startBlock),
          HONEY_WEB_STAKE_COURT_ID: '1',
          HONEY_WEB_STAKE_CORE: core,
          HONEY_WEB_HONEY_TOKEN: TOKENS.HNY,
          GNOSIS_LOGS_PAGE_BLOCKS: '200',
        }),
        evidenceFromBlock: String(startBlock),
      };
      const deps = liveDependencies(p, { scan: scanSpy as never });
      const view = {
        core,
        coreId: 0n,
        kit: fixtureKit,
        jury: { roundId: '0', seats: [{ voteId: '0', voted: true, choice: '1' }], riskToken: TOKENS.HNY },
      } as never;
      const summary = { coreId: '0', periodIndex: 4, periodStartedAt: '1700000400', repartitions: '2', heldPerSeatRaw: '50', tally: null, ruling: { choice: '1', tied: false }, settled: true, result: null };

      const history = await deps.keeperHistory!(view, summary, actor, headBlock);
      expect(scanSpy).not.toHaveBeenCalled();
      expect(ethCalls).toBe(1); // Only sortitionModule lookup; zero getRoundInfo binary searches.
      expect(history).toEqual({
        dates: { vote: '1700000200', execution: '1700000400', settled: '1700000500' },
        reasons: ['Covenant alignment'],
        amounts: { lostRaw: '0', feeRaw: '10', walletShareRaw: '25' },
      });
    } finally {
      await Promise.all([rpc.close(), subgraph.close()]);
    }
  });

  it('rejects non-canonical tail reward logs when merging indexedCourtHistory with an RPC tail', async () => {
    const startBlock = 1_000n;
    const indexBlock = 119_996n;
    const headBlock = 120_000n;
    const badHash = ('0x' + 'ff'.repeat(32)) as Hex;
    const tailTx = ('0x' + 'bb'.repeat(32)) as Hex;
    const hashFor = (n: bigint): Hex => ('0x' + n.toString(16).padStart(64, '0')) as Hex;

    const rpc = await startJsonServer(({ method, params }: { method: string; params?: unknown[] }) => {
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_getBlockByNumber') {
        const num = BigInt(String(params?.[0]));
        return { number: `0x${num.toString(16)}`, hash: hashFor(num), parentHash: '0x' + '00'.repeat(32), timestamp: '0x6553f100' };
      }
      throw Error(`Unexpected RPC method: ${method}`);
    });
    const subgraph = await startJsonServer(() => ({
      data: {
        _meta: { block: { number: Number(indexBlock), hash: hashFor(indexBlock) }, hasIndexingErrors: false },
        deployment,
        courtPeriodChanges: [{ period: 4, blockNumber: '90000', logIndex: '1', timestamp: '1700000400' }],
        courtVotes: [],
        courtRewardPenalties: [],
      },
    }));

    try {
      const scanSpy = vi.fn(async (filter: { event: { name: string } }) => {
        if (filter.event.name !== keeperRewardEvent.name) return [];
        return [{
          address: core,
          blockNumber: headBlock,
          blockHash: badHash, // Does not match canonical hashFor(headBlock).
          transactionHash: tailTx,
          logIndex: 0,
          args: { _account: actor, _amountPnk: -10n, _amountFee: 0n, _feeToken: TOKENS.HNY },
        }];
      });
      const p = {
        ...parseProfile({
          HONEY_WEB_CHAIN_ID: '100',
          GNOSIS_RPC_URL: rpc.url,
          HONEY_SUBGRAPH_URL: subgraph.url,
          ONEHIVE_CONVICTION_VOTING: ONEHIVE.CONVICTION_VOTING,
          ONEHIVE_DISPUTABLE_VOTING: ONEHIVE.DISPUTABLE_VOTING,
          ONEHIVE_AGREEMENT: ONEHIVE.AGREEMENT,
          HONEY_WEB_ADAPTER: adapter,
          HONEY_WEB_ADAPTER_FROM_BLOCK: String(startBlock),
          HONEY_WEB_STAKE_COURT_ID: '1',
          HONEY_WEB_STAKE_CORE: core,
          HONEY_WEB_HONEY_TOKEN: TOKENS.HNY,
          GNOSIS_LOGS_PAGE_BLOCKS: '200',
        }),
        evidenceFromBlock: String(startBlock),
      };
      const deps = liveDependencies(p, { scan: scanSpy as never });
      const view = { core, coreId: 0n, kit: fixtureKit, jury: { roundId: '0', seats: [], riskToken: TOKENS.HNY } } as never;
      const summary = { coreId: '0', periodIndex: 4, periodStartedAt: '1700000400', repartitions: '2', heldPerSeatRaw: '50', tally: null, ruling: { choice: '1', tied: false }, settled: true, result: null };

      const history = await deps.keeperHistory!(view, summary, actor, headBlock);
      expect(history.dates.execution).toBe('1700000400');
      expect(history.amounts).toBeNull();
    } finally {
      await Promise.all([rpc.close(), subgraph.close()]);
    }
  });
});
