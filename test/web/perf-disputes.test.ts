import { createServer } from 'node:http';
import { MessageChannel, Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  keccak256,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { adapterAbi, blockhashRngAbi, classicAbi, coreAbi, eligibilityAbi, sortitionAbi } from '@1hive/honey-sdk/kleros-abis';
import { erc20Abi } from '@1hive/honey-sdk/abis/erc20';
import { ONEHIVE, TOKENS } from '@1hive/honey-sdk/onehive/addresses';
import { keeperRewardEvent } from '@1hive/honey-sdk/web/keeper';
import type { StakeDeps } from '@1hive/honey-sdk/web/stake';
import { findFirstBlock, liveDependencies, query } from '../../src/web/queries.js';
import { parseProfile } from '../../src/web/profile.js';
import { actor as fixtureActor, adapter as fixtureAdapter, core as fixtureCore, fixture, kit as fixtureKit } from './fixture.js';

const ACCT_A = fixtureActor;
const ACCT_B = '0x2222222222222222222222222222222222222222' as Address;
const MODULE = '0x6666666666666666666666666666666666666666' as Address;
const ELIGIBILITY = '0x7777777777777777777777777777777777777777' as Address;
const RNG = '0xde6368512b66956144742461ecfa10639b12f443' as Address;
const RNG_CODE = '0x60016002' as Hex;
const RNG_HASH = keccak256(RNG_CODE);
const BLOCK_HASH = ('0x' + 'a5'.repeat(32)) as Hex;
const BLOCK_HASH_ALT = ('0x' + 'b6'.repeat(32)) as Hex;

const openServers: Array<ReturnType<typeof createServer>> = [];
const openWorkers: Worker[] = [];

afterEach(async () => {
  await Promise.all(openWorkers.splice(0).map(w => w.terminate()));
  await Promise.all(openServers.splice(0).map(s => new Promise<void>(resolve => s.close(() => resolve()))));
});

async function startRpcServer(handler: (req: { method: string; params?: unknown[] | undefined }) => unknown) {
  const calls: Array<{ method: string; params?: unknown[] | undefined }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const items = Array.isArray(body) ? body : [body];
    const replies = items.map((item: { id: unknown; method: string; params?: unknown[] }) => {
      calls.push({ method: item.method, params: item.params });
      const result = handler({ method: item.method, params: item.params });
      return { jsonrpc: '2.0', id: item.id, result };
    });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(Array.isArray(body) ? replies : replies[0]));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  openServers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('Expected TCP port');
  return { url: `http://127.0.0.1:${addr.port}`, calls };
}

function makeBlockHex(n: bigint) {
  return '0x' + n.toString(16);
}

describe('findFirstBlock', () => {
  it('finds exact boundaries and finishes 500k span in <= 6 rounds', async () => {
    expect(await findFirstBlock(100n, 108n, async b => b >= 100n)).toBe(100n);
    expect(await findFirstBlock(100n, 108n, async b => b >= 108n)).toBe(108n);
    expect(await findFirstBlock(100n, 108n, async b => b >= 104n)).toBe(104n);
    expect(await findFirstBlock(100n, 105n, async b => b >= 103n)).toBe(103n);
    expect(await findFirstBlock(100n, 100n, async () => true)).toBe(100n);

    let rounds = 0;
    let activeInWave = 0;
    let waveScheduled = false;
    const found = await findFirstBlock(0n, 500_000n, async b => {
      if (!waveScheduled) {
        waveScheduled = true;
        rounds++;
        queueMicrotask(() => { waveScheduled = false; activeInWave = 0; });
      }
      activeInWave++;
      void activeInWave;
      await Promise.resolve();
      return b >= 371_429n;
    }, 8);
    expect(found).toBe(371_429n);
    expect(rounds).toBeLessThanOrEqual(6);
  });
});

describe('keeperHistory canonical-verified settlement cache', () => {
  it('caches settled reward window across calls and invalidates on block hash reorg', async () => {
    const startBlock = 1000n;
    const executionBlock = 2000n;
    const settleStart = 2100n;
    const settleEnd = 2120n;
    const headBlock = 4000n;
    let endHash: Hex = ('0x' + '11'.repeat(32)) as Hex;
    const blockHashFor = (n: bigint): Hex => n === settleEnd ? endHash : ('0x' + n.toString(16).padStart(64, '0')) as Hex;

    const rpc = await startRpcServer(({ method, params }) => {
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_getBlockByNumber') {
        const tag = String(params?.[0]);
        const num = tag === 'latest' ? headBlock : BigInt(tag);
        return {
          number: makeBlockHex(num),
          hash: blockHashFor(num),
          parentHash: '0x' + '00'.repeat(32),
          timestamp: makeBlockHex(1_700_000_000n + (num - startBlock)),
        };
      }
      if (method === 'eth_call') {
        const [tx, blockTag] = params as [{ to: string; data: Hex }, string];
        const decoded = decodeFunctionData({ abi: coreAbi, data: tx.data });
        if (decoded.functionName === 'getRoundInfo') {
          const num = BigInt(blockTag);
          const repartitions = num < settleStart ? 0n : num < settleEnd ? 1n : 6n;
          return encodeFunctionResult({
            abi: coreAbi,
            functionName: 'getRoundInfo',
            result: {
              disputeKitID: 1n, pnkAtStakePerJuror: 50n, totalFeesForJurors: 0n,
              nbVotes: 3n, repartitions, pnkPenalties: 0n,
              drawnJurors: [ACCT_A, ACCT_A, ACCT_A], drawnJurorFromCourtIDs: [1n, 1n, 1n],
              sumFeeRewardPaid: 0n, sumPnkRewardPaid: 0n, feeToken: TOKENS.HNY,
              drawIterations: 3n, courtParamsIndex: 0n,
              __gap: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n] as const,
            },
          });
        }
      }
      throw Error(`Unexpected RPC method: ${method}`);
    });

    const scanSpy = vi.fn(async () => [{
      address: fixtureCore,
      blockNumber: settleEnd,
      blockHash: endHash,
      transactionHash: ('0x' + 'cc'.repeat(32)) as Hex,
      logIndex: 0,
      removed: false,
      topics: encodeEventTopics({ abi: [keeperRewardEvent], eventName: 'JurorRewardPenalty', args: { _account: ACCT_A, _disputeID: 0n, _roundID: 0n } }),
      data: '0x' as Hex,
      eventName: 'JurorRewardPenalty',
      args: {
        _account: ACCT_A, _disputeID: 0n, _roundID: 0n,
        _degreeOfCoherencyPnk: 10000n, _degreeOfCoherencyFee: 0n,
        _amountPnk: -10n, _amountFee: 0n, _feeToken: TOKENS.HNY,
      },
    }]);

    const p = {
      ...parseProfile({
        HONEY_WEB_CHAIN_ID: '100',
        GNOSIS_RPC_URL: rpc.url,
        ONEHIVE_CONVICTION_VOTING: ONEHIVE.CONVICTION_VOTING,
        ONEHIVE_DISPUTABLE_VOTING: ONEHIVE.DISPUTABLE_VOTING,
        ONEHIVE_AGREEMENT: ONEHIVE.AGREEMENT,
        HONEY_WEB_ADAPTER: fixtureAdapter,
        HONEY_WEB_ADAPTER_FROM_BLOCK: String(startBlock),
        HONEY_WEB_STAKE_COURT_ID: '1',
        HONEY_WEB_STAKE_CORE: fixtureCore,
        HONEY_WEB_HONEY_TOKEN: TOKENS.HNY,
        GNOSIS_LOGS_PAGE_BLOCKS: '200',
      }),
      evidenceFromBlock: String(startBlock),
      verifiedTestDao: true,
      source: 'chain' as const,
    };
    const deps = liveDependencies(p, { cacheDisplayMetadata: true, scan: scanSpy as never });
    const view = { core: fixtureCore, coreId: 0n, kit: fixtureKit, jury: { roundId: '0', seats: [], riskToken: TOKENS.HNY } } as never;
    const summary = { coreId: '0', periodIndex: 4, periodStartedAt: String(1_700_000_000n + (executionBlock - startBlock)), repartitions: '6', heldPerSeatRaw: '50', tally: null, ruling: { choice: '1', tied: false }, settled: true, result: null };

    const first = await deps.keeperHistory!(view, summary, ACCT_A, headBlock);
    expect(first.dates.settled).toBe(String(1_700_000_000n + (settleEnd - startBlock)));
    expect(first.amounts).toEqual({ lostRaw: '10' });
    expect(scanSpy).toHaveBeenCalledTimes(1);

    const callsAfterFirst = rpc.calls.length;
    const second = await deps.keeperHistory!(view, summary, ACCT_A, headBlock);
    expect(second.dates.settled).toBe(first.dates.settled);
    expect(second.amounts).toEqual({ lostRaw: '10' });
    expect(scanSpy).toHaveBeenCalledTimes(1);
    const secondCalls = rpc.calls.slice(callsAfterFirst);
    expect(secondCalls.filter(c => c.method === 'eth_call')).toHaveLength(0);

    // After canonicalBlocks' 1s TTL expires, same endHash still hits settledHistoryCache with 1 block check and 0 eth_call/scans.
    await new Promise(r => setTimeout(r, 1050));
    const callsBeforeThird = rpc.calls.length;
    const third = await deps.keeperHistory!(view, summary, ACCT_A, headBlock);
    expect(third.dates.settled).toBe(first.dates.settled);
    expect(scanSpy).toHaveBeenCalledTimes(1);
    const thirdCalls = rpc.calls.slice(callsBeforeThird);
    expect(thirdCalls.filter(c => c.method === 'eth_call')).toHaveLength(0);
    expect(thirdCalls.filter(c => c.method === 'eth_getBlockByNumber' && BigInt(String(c.params?.[0])) === settleEnd)).toHaveLength(1);

    // Simulate canonical block hash change at settleEnd -> cache must invalidate and recompute.
    endHash = ('0x' + '22'.repeat(32)) as Hex;
    await new Promise(r => setTimeout(r, 1050));
    const fourth = await deps.keeperHistory!(view, summary, ACCT_A, headBlock);
    expect(fourth.dates.settled).toBe(first.dates.settled);
    expect(scanSpy).toHaveBeenCalledTimes(2);
  }, 10_000);
});

describe('keeper reopen fast path', () => {
  function makeKeeperFixture(phase: 0 | 2) {
    const base = fixture({ chain: 100, partyEvidence: true, stakePhase: phase });
    const p = {
      ...parseProfile({
        HONEY_WEB_CHAIN_ID: '100',
        GNOSIS_RPC_URL: 'https://rpc.example.test',
        ONEHIVE_CONVICTION_VOTING: ONEHIVE.CONVICTION_VOTING,
        ONEHIVE_DISPUTABLE_VOTING: ONEHIVE.DISPUTABLE_VOTING,
        ONEHIVE_AGREEMENT: ONEHIVE.AGREEMENT,
        HONEY_WEB_ADAPTER: fixtureAdapter,
        HONEY_WEB_ADAPTER_FROM_BLOCK: '40',
        HONEY_WEB_STAKE_COURT_ID: '1',
        HONEY_WEB_STAKE_CORE: fixtureCore,
        HONEY_WEB_HONEY_TOKEN: TOKENS.HNY,
      }),
      verifiedTestDao: true,
      jurySimulation: true,
      source: 'chain' as const,
      drawRng: RNG,
      drawRngCodeHash: RNG_HASH,
    };
    const drawCode = vi.fn(async (address: string, hash: string) =>
      address.toLowerCase() === RNG.toLowerCase() && hash === BLOCK_HASH ? RNG_CODE : undefined);
    const blockSpy = vi.fn(async () => ({ hash: BLOCK_HASH, number: 7654321n, timestamp: 1760000000n }));
    const stake: StakeDeps = {
      ...base.stake!,
      async chain() { return 100; },
      block: blockSpy,
      async call(tx, hash) {
        const to = tx.to.toLowerCase();
        if (to === RNG.toLowerCase()) {
          return encodeFunctionResult({ abi: blockhashRngAbi, functionName: 'consumer', result: MODULE });
        }
        if (to === MODULE.toLowerCase()) {
          const decoded = decodeFunctionData({ abi: sortitionAbi, data: tx.data });
          if (decoded.functionName === 'core') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'core', result: fixtureCore });
          if (decoded.functionName === 'rng') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'rng', result: RNG });
          if (decoded.functionName === 'phase') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'phase', result: phase });
          if (decoded.functionName === 'disputesWithoutJurors') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'disputesWithoutJurors', result: 0n });
        }
        if (to === fixtureCore.toLowerCase()) {
          const decoded = decodeFunctionData({ abi: coreAbi, data: tx.data });
          if (decoded.functionName === 'sortitionModule') return encodeFunctionResult({ abi: coreAbi, functionName: 'sortitionModule', result: MODULE });
          if (decoded.functionName === 'pinakion') return encodeFunctionResult({ abi: coreAbi, functionName: 'pinakion', result: TOKENS.HNY });
        }
        return base.stake!.call(tx, hash);
      },
    };
    const origRead = base.client.readContract.bind(base.client);
    const client = {
      ...base.client,
      getBlockNumber: async () => 7654320n,
      readContract: (async (args: Parameters<typeof origRead>[0]) => {
        if (args.functionName === 'getJurorLeftoverPNK') return 0n;
        return origRead(args);
      }) as typeof base.client.readContract,
    };
    return { p, deps: { client, index: base.index, stake, drawCode }, drawCode, blockSpy };
  }

  it('skips discoverKeeperReopen and drawCode when stakingOpen is true', async () => {
    const f = makeKeeperFixture(0);
    const res = await query(f.p, { op: 'keeper', account: ACCT_A, reopen: true }, f.deps) as { stakingOpen: boolean; reopen: unknown };
    expect(res.stakingOpen).toBe(true);
    expect(res.reopen).toBeNull();
    expect(f.drawCode).not.toHaveBeenCalled();
    expect(f.blockSpy).not.toHaveBeenCalled();
  });

  it('runs discoverKeeperReopen and re-pins to reopen.block when stakingOpen is false', async () => {
    const f = makeKeeperFixture(2);
    const res = await query(f.p, { op: 'keeper', account: ACCT_A, reopen: true }, f.deps) as { block: string; stakingOpen: boolean; reopen: { available: boolean; block: string } };
    expect(res.stakingOpen).toBe(false);
    expect(res.reopen).toMatchObject({ available: true, block: '7654321' });
    expect(res.block).toBe('7654321');
    expect(f.drawCode).toHaveBeenCalledTimes(1);
    expect(f.blockSpy).toHaveBeenCalledTimes(1);
  });
});

describe('list-worker.mjs display caching for keeper and keeper-cases', () => {
  it('caches keeper and keeper-cases per account at one block and refreshes on indexFloor', async () => {
    let headNum = 100n;
    let headHash: Hex = BLOCK_HASH;
    const rpc = await startRpcServer(({ method, params }) => {
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_blockNumber') return makeBlockHex(headNum);
      if (method === 'eth_getBlockByNumber') {
        return {
          number: makeBlockHex(headNum),
          hash: headHash,
          parentHash: '0x' + '00'.repeat(32),
          timestamp: makeBlockHex(1_700_000_000n + headNum),
        };
      }
      if (method === 'eth_call') {
        const [{ to, data }] = params as [{ to: string; data: Hex }];
        const addr = to.toLowerCase();
        if (addr === fixtureAdapter.toLowerCase()) {
          const d = decodeFunctionData({ abi: adapterAbi, data });
          if (d.functionName === 'core') return encodeFunctionResult({ abi: adapterAbi, functionName: 'core', result: fixtureCore });
          if (d.functionName === 'honey') return encodeFunctionResult({ abi: adapterAbi, functionName: 'honey', result: TOKENS.HNY });
        }
        if (addr === fixtureCore.toLowerCase()) {
          const d = decodeFunctionData({ abi: coreAbi, data });
          if (d.functionName === 'pinakion') return encodeFunctionResult({ abi: coreAbi, functionName: 'pinakion', result: TOKENS.HNY });
          if (d.functionName === 'sortitionModule') return encodeFunctionResult({ abi: coreAbi, functionName: 'sortitionModule', result: MODULE });
          if (d.functionName === 'jurorNft') return encodeFunctionResult({ abi: coreAbi, functionName: 'jurorNft', result: zeroAddress });
          if (d.functionName === 'courts') return encodeFunctionResult({ abi: coreAbi, functionName: 'courts', result: [0n, 100n, 5000n, 100n, ELIGIBILITY] });
          if (d.functionName === 'getAdditionalCourtParams') return encodeFunctionResult({ abi: coreAbi, functionName: 'getAdditionalCourtParams', result: { hiddenVotes: false, jurorsForCourtJump: 100n, timesPerPeriod: [60n, 60n, 60n, 60n] } });
          if (d.functionName === 'getTimesPerPeriod') return encodeFunctionResult({ abi: coreAbi, functionName: 'getTimesPerPeriod', result: [60n, 60n, 60n, 60n] as const });
        }
        if (addr === MODULE.toLowerCase()) {
          const d = decodeFunctionData({ abi: sortitionAbi, data });
          if (d.functionName === 'core') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'core', result: fixtureCore });
          if (d.functionName === 'phase') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'phase', result: 0 });
          if (d.functionName === 'totalStaked') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'totalStaked', result: 1000n });
          if (d.functionName === 'maxStakePerJuror') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'maxStakePerJuror', result: 10_000n });
          if (d.functionName === 'maxTotalStaked') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'maxTotalStaked', result: 100_000n });
          if (d.functionName === 'delayedStakeReadIndex') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'delayedStakeReadIndex', result: 1n });
          if (d.functionName === 'delayedStakeWriteIndex') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'delayedStakeWriteIndex', result: 0n });
          if (d.functionName === 'getJurorBalance') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'getJurorBalance', result: [0n, 0n, 0n, 0n] as never });
          if (d.functionName === 'getJurorLeftoverPNK') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'getJurorLeftoverPNK', result: 0n });
        }
        if (addr === ELIGIBILITY.toLowerCase()) {
          const d = decodeFunctionData({ abi: eligibilityAbi, data });
          if (d.functionName === 'isEligible') return encodeFunctionResult({ abi: eligibilityAbi, functionName: 'isEligible', result: true });
        }
        if (addr === TOKENS.HNY.toLowerCase()) {
          const d = decodeFunctionData({ abi: erc20Abi, data });
          if (d.functionName === 'symbol') return encodeFunctionResult({ abi: erc20Abi, functionName: 'symbol', result: 'TESTHNY' });
          if (d.functionName === 'decimals') return encodeFunctionResult({ abi: erc20Abi, functionName: 'decimals', result: 18 });
          if (d.functionName === 'balanceOf') return encodeFunctionResult({ abi: erc20Abi, functionName: 'balanceOf', result: d.args[0].toLowerCase() === ACCT_A.toLowerCase() ? 500n : 900n });
        }
        if (addr === ONEHIVE.CONVICTION_VOTING.toLowerCase() || addr === ONEHIVE.DISPUTABLE_VOTING.toLowerCase()) {
          return encodeAbiParameters([{ type: 'uint256' }], [0n]);
        }
        if (addr === fixtureKit.toLowerCase()) {
          const d = decodeFunctionData({ abi: classicAbi, data });
          void d;
        }
      }
      return '0x' + '00'.repeat(32);
    });

    const profile = {
      ...parseProfile({
        HONEY_WEB_CHAIN_ID: '100',
        GNOSIS_RPC_URL: rpc.url,
        ONEHIVE_CONVICTION_VOTING: ONEHIVE.CONVICTION_VOTING,
        ONEHIVE_DISPUTABLE_VOTING: ONEHIVE.DISPUTABLE_VOTING,
        ONEHIVE_AGREEMENT: ONEHIVE.AGREEMENT,
        HONEY_WEB_ADAPTER: fixtureAdapter,
        HONEY_WEB_ADAPTER_FROM_BLOCK: '40',
        HONEY_WEB_STAKE_COURT_ID: '1',
        HONEY_WEB_STAKE_CORE: fixtureCore,
        HONEY_WEB_HONEY_TOKEN: TOKENS.HNY,
      }),
      verifiedTestDao: true,
      source: 'chain' as const,
    };

    const worker = new Worker(new URL('../../src/web/list-worker.mjs', import.meta.url), {
      workerData: profile, env: profile.env, execArgv: [], stdout: true, stderr: true,
    });
    openWorkers.push(worker);
    const [ready] = await once(worker, 'message');
    expect(ready).toBe('ready');

    const ask = async (request: Record<string, unknown>) => {
      const { port1, port2 } = new MessageChannel();
      try {
        const reply = once(port1, 'message');
        worker.postMessage({ request, port: port2 }, [port2]);
        const [msg] = await reply;
        if (msg.error) throw Error(`Worker error: ${msg.error}`);
        return msg.data;
      } finally { port1.close(); }
    };

    const kA1 = await ask({ op: 'keeper', account: ACCT_A });
    expect(kA1.standing.balanceRaw).toBe('500');
    const countAfterA1 = rpc.calls.length;

    const kA2 = await ask({ op: 'keeper', account: ACCT_A });
    expect(kA2.standing.balanceRaw).toBe('500');
    expect(rpc.calls.length).toBe(countAfterA1);

    const kB1 = await ask({ op: 'keeper', account: ACCT_B });
    expect(kB1.standing.balanceRaw).toBe('900');
    expect(rpc.calls.length).toBeGreaterThan(countAfterA1);

    // keeper-cases cached per account
    const kc1 = await ask({ op: 'keeper-cases', account: ACCT_A, page: 1 });
    expect(kc1.rows).toEqual([]);
    const countAfterKc1 = rpc.calls.length;
    const kc2 = await ask({ op: 'keeper-cases', account: ACCT_A, page: 1 });
    expect(kc2.rows).toEqual([]);
    expect(rpc.calls.length).toBe(countAfterKc1);

    // Advancing indexFloor forces a fresh block read and clears old blockHash cache
    headNum = 105n;
    headHash = BLOCK_HASH_ALT;
    const kA3 = await ask({ op: 'keeper', account: ACCT_A, indexFloor: '105' });
    expect(kA3.block).toBe('105');
    expect(rpc.calls.length).toBeGreaterThan(countAfterKc1);
  }, 15_000);
});
