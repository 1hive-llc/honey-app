import { parseAbiItem } from 'viem';
import { afterEach, expect, it, vi } from 'vitest';
import { agreementAddress } from '@1hive/honey-sdk/onehive/tools/celeste';
import { convictionVotingAddress } from '@1hive/honey-sdk/onehive/tools/governance';
import { decisionVotingAddress } from '@1hive/honey-sdk/onehive/tools/decision';
import { liveDependencies, query } from '../../src/web/queries.js';
import { createLogHistory, maxRequestLogCalls, maxScanCalls } from '../../src/web/log-history.js';
import { parseProfile } from '../../src/web/profile.js';
import { actor, adapter, block, fixture } from '../../src/web/synthetic-chain.js';

const rpcUrl = 'https://rpc.example.test';
const logsUrl = 'https://logs.example.test';
const indexUrl = 'https://index.example.test';
const hash = '0x' + 'ab'.repeat(32);
afterEach(() => vi.unstubAllGlobals());

function setup(settings: Record<string, string> = {}) {
  const chain = fixture({ chain: 100 });
  const methods: string[] = [];
  const ranges: [bigint, bigint][] = [];
  const start = block - 99999n;
  const profile = { ...parseProfile({ GNOSIS_RPC_URL: rpcUrl, ...settings }), proposalFromBlock: String(start) };
  let head = block;
  let indexedBlock = block;
  let anchor = hash;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const call = JSON.parse(String(init.body));
    if (url === indexUrl) {
      return Response.json({ data: {
        _meta: { block: { number: Number(indexedBlock), hash: anchor }, hasIndexingErrors: false },
        deployment: {
          convictionVoting: convictionVotingAddress(profile.contracts.conviction),
          decisionVoting: decisionVotingAddress(profile.contracts.decision),
          agreement: agreementAddress(profile.contracts.agreement),
          honey: profile.honey,
        },
        proposal: { title: 'Fixture proposal', link: '0x', creator: actor, requestedAmount: String(10n ** 20n), stable: true, beneficiary: actor, actionId: '121', createdAt: '1760000000' },
        supportEvents: [],
        challenges: [{ id: '7', actionId: '121', blockNumber: String(start), logIndex: '1' }],
        decision: { creator: actor, context: '0x', executionScript: '0x', executedAt: '1760000000' },
      } });
    }
    if (![rpcUrl, logsUrl].includes(new URL(url).origin)) throw Error('Unexpected fixture endpoint');
    methods.push(call.method);
    let result;
    if (call.method === 'eth_getLogs') {
      ranges.push([BigInt(call.params[0].fromBlock), BigInt(call.params[0].toBlock)]);
      result = [];
    } else if (call.method === 'eth_getBlockByNumber') {
      result = { number: call.params[0], hash: anchor, timestamp: '0x68e77800' };
    } else if (call.method === 'eth_blockNumber') {
      result = '0x' + head.toString(16);
    } else {
      result = await chain.rpc(call.method, call.params ?? []);
    }
    return Response.json({ jsonrpc: '2.0', id: call.id, result });
  });
  return {
    profile, ranges, methods, start, deps: liveDependencies(profile),
    advance() { head++; }, lag() { indexedBlock--; }, reorg() { anchor = '0x' + 'cd'.repeat(32); },
  };
}

const proposalView = { op: 'detail', kind: 'proposals', id: '21', account: actor } as const;

it('bounds a proposal view spanning 100,000 blocks on a shared RPC and preserves unknown history', async () => {
  const { profile, deps, methods, ranges, advance } = setup();
  const result = await query(profile, proposalView, deps);
  console.log('Proposal fixture getLogs:', ranges.length, 'total RPC:', methods.length);
  expect(result).toMatchObject({ id: '21', metadata: null, accountStakeHistory: null });
  expect(ranges).toHaveLength(68);
  expect(ranges.length).toBeLessThan(maxRequestLogCalls);

  advance();
  const priorCalls = methods.length;
  await query(profile, proposalView, deps);
  expect(ranges.slice(68)).toEqual(Array.from({ length: 3 }, () => [block + 1n, block + 1n]));
  console.log('Proposal reload getLogs:', ranges.length - 68, 'total RPC:', methods.length - priorCalls);
});

it('coalesces a 100,000-block scan with 2,000-block pages and reads only new blocks on reload', async () => {
  const { deps, ranges, start, reorg } = setup({ GNOSIS_LOGS_RPC_URL: logsUrl });
  const results = await Promise.all([
    deps.accountChallenges!(actor, start, block),
    deps.accountChallenges!(actor, start, block),
  ]);
  expect(results).toEqual([[], []]);
  expect(ranges).toHaveLength(50);
  expect(ranges[0]).toEqual([start, start + 1999n]);
  await deps.accountChallenges!(actor, start, block + 1n);
  expect(ranges.slice(50)).toEqual([[block + 1n, block + 1n]]);
  reorg();
  await deps.accountChallenges!(actor, start, block + 1n);
  expect(ranges).toHaveLength(102);
});

it('uses a custom page size and rejects a scan over budget without accepting empty history', async () => {
  const { deps, ranges } = setup({ GNOSIS_LOGS_PAGE_BLOCKS: '5' });
  await expect(deps.accountChallenges!(actor, 1n, 11n)).resolves.toEqual([]);
  expect(ranges).toEqual([[1n, 5n], [6n, 10n], [11n, 11n]]);
  await expect(deps.accountChallenges!(adapter, 1n, BigInt(maxScanCalls * 5 + 1))).rejects.toMatchObject({ code: 'unavailable' });
  expect(ranges).toHaveLength(3);
  expect(() => parseProfile({ GNOSIS_RPC_URL: rpcUrl, GNOSIS_LOGS_PAGE_BLOCKS: '0' })).toThrow();
});

it('shares the request budget across distinct event scans', async () => {
  const { profile, ranges } = setup({ GNOSIS_LOGS_PAGE_BLOCKS: '1' });
  const filter = {
    address: actor, event: parseAbiItem('event FixtureEvent(uint256 indexed id)'),
    fromBlock: 1n, toBlock: BigInt(maxScanCalls), strict: true,
  } as const;
  const scan = createLogHistory(profile)({ remaining: maxRequestLogCalls });
  await expect(scan({ ...filter, args: { id: 1n } })).resolves.toEqual([]);
  await expect(scan({ ...filter, args: { id: 2n } })).resolves.toEqual([]);
  await expect(scan({ ...filter, args: { id: 3n } })).rejects.toMatchObject({ code: 'unavailable' });
  expect(ranges).toHaveLength(maxRequestLogCalls);
  await expect(scan({ ...filter, args: { id: 1n } })).resolves.toEqual([]);
  expect(ranges).toHaveLength(maxRequestLogCalls);
});

it('uses the index for proposal, support, challenge and Decision history, then reads only a lagging tail', async () => {
  const { profile, deps, ranges, start, lag } = setup({ HONEY_SUBGRAPH_URL: indexUrl });
  const agreement = agreementAddress(profile.contracts.agreement);
  const conviction = convictionVotingAddress(profile.contracts.conviction);
  expect(await deps.proposalMetadata!(21n, block)).toMatchObject({ title: 'Fixture proposal' });
  expect(await deps.stakeHistoryEvents!(conviction, 21n, start, block)).toEqual([]);
  expect(await deps.challengeEvents!(agreement, 121n, 7n, start, block)).toMatchObject([{ blockNumber: start }]);
  expect(await deps.decisionStart!(0n, start, block)).toMatchObject({ creator: actor });
  expect(await deps.decisionExecuted!(0n, start, block)).toBe(1760000000n);
  expect(await query(profile, proposalView, deps)).toMatchObject({ metadata: { title: 'Fixture proposal' } });
  expect(ranges).toEqual([]);
  lag();
  expect(await deps.stakeHistoryEvents!(conviction, 21n, start, block)).toEqual([]);
  expect(ranges).toEqual([[block, block], [block, block]]);
});
