import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeFunctionResult, keccak256, type Abi, type Address, type Hex } from 'viem';
import { blockhashRngAbi, coreAbi, sortitionAbi } from '@1hive/honey-sdk/kleros-abis';
import type { StakeDeps } from '@1hive/honey-sdk/web/stake';
import { query } from '../../src/web/queries.js';
import { webServer, type AppDeployment } from '../../src/web/server.js';
import { parseProfile } from '../../src/web/profile.js';
import { actor as fixtureActor, adapter as fixtureAdapter, core as fixtureCore, fixture, kit as fixtureKit } from './fixture.js';
import { ONEHIVE, TOKENS } from '@1hive/honey-sdk/onehive/addresses';
import type { PublicClient } from 'viem';

const ORIGIN = 'http://127.0.0.1:8471';
const ACCT = '0x00000000000000000000000000000000000000a1' as const;
const CORE = '0x070f9b6e36d03c670873d673f05cc4cde39cd97d' as const;
const TEST_HNY = '0xdbcfce80ea2f9cd0d0133623b0846c32d6415907' as const;
const CHECKPOINT = {
  blockNumber: 49814595n,
  blockHash: '0x3d9b3faeeca04c5b8b0c8f140a439588b14d3ac8e6fbe596bc07fa37f5f4a0bd' as const,
};

function makePublicTestDao(withPublicCourt: boolean) {
  const baseProfile = {
    ...parseProfile({
      HONEY_WEB_CHAIN_ID: '100',
      GNOSIS_RPC_URL: 'https://rpc.example.test',
      ONEHIVE_DAO_KERNEL: '0x7716e0dc6a5a2a8f9a4fcd261aa4f7eff13e072c',
      ONEHIVE_CONVICTION_VOTING: '0x7cd513d32d7bd7d9c52fbf96733d0e08e46b831a',
      ONEHIVE_DISPUTABLE_VOTING: '0xf47c3d5402bd1cc9c11d02ecc95b10c14683b9b4',
      ONEHIVE_AGREEMENT: '0x86917e6ee6ceee2992fccca0c1ba1c68bd287ded',
      HONEY_WEB_ADAPTER: '0x8def5098de8d160cb8fd1e7ef6576133ac5fca01',
      HONEY_WEB_ADAPTER_FROM_BLOCK: '49814595',
      HONEY_WEB_STAKE_COURT_ID: '1',
      HONEY_WEB_STAKE_CORE: CORE,
      HONEY_WEB_APPEAL_KIT: '0x00000000000000000000000000000000000000b1',
      HONEY_WEB_HONEY_TOKEN: TEST_HNY,
      HONEY_WEB_IDENTITY_REGISTRY: '0x5b908b50f8cee1e34580464a03b8df2d583e331c',
    }),
    verifiedTestDao: true,
    jurySimulation: true,
    source: 'chain' as const,
    ...(withPublicCourt
      ? {
          drawRng: '0xde6368512b66956144742461ecfa10639b12f443' as const,
          drawRngCodeHash: '0xcf54f7a2a51ee9f70c2d3f139625c701ae6fe40580e67464ff016963e252623a' as const,
        }
      : {}),
  };

  const seen: unknown[] = [];
  const run = async (q: unknown) => {
    seen.push(q);
    return { ok: true };
  };
  const deployment: AppDeployment = {
    profile: baseProfile,
    run,
    verifiedBinding: {
      client: {} as PublicClient,
      deployment: {
        label: 'test-dao',
        chainId: 100,
        checkpoint: CHECKPOINT,
        contracts: { KeeperCore: { address: CORE } },
      } as never,
      ...(withPublicCourt ? { publicCourt: 'web' as const } : {}),
    },
  };
  const server = webServer(baseProfile, run, 'profile', 20000, deployment);
  return { server, seen };
}

async function reqJson(server: ReturnType<typeof webServer>, url: string, input?: unknown) {
  const body = input === undefined ? '' : JSON.stringify(input);
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    url,
    method: body ? 'POST' : 'GET',
    socket: { localPort: 8471, remoteAddress: '127.0.0.1' },
    headers: {
      host: '127.0.0.1:8471',
      'x-honey-read': '1',
      ...(body ? { origin: ORIGIN, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {}),
    },
  });
  let status = 0;
  let raw = '';
  const res = Object.assign(new EventEmitter(), {
    writeHead(code: number) { status = code; return this; },
    end(data: Buffer | string) { raw = String(data); },
  });
  await Reflect.apply(server.listeners('request')[0]!, server, [req, res]);
  return { status, json: () => JSON.parse(raw) };
}

describe('public chain-100 test-dao court progression routes', () => {
  it('advertises all court capabilities and enables reopen discovery when publicCourt is verified', async () => {
    const { server, seen } = makePublicTestDao(true);
    const binding = await reqJson(server, '/api/signing-binding');
    expect(binding.status).toBe(200);
    expect(binding.json().capabilities).toEqual(['jury.draw', 'court.passPhase', 'case.startVoting', 'keeper.reopen']);

    const keeper = await reqJson(server, `/api/keeper?account=${ACCT}`);
    expect(keeper.status).toBe(200);
    expect(seen).toMatchObject([{ op: 'keeper', account: ACCT, reopen: true }]);
  });

  it('accepts pass-phase, draw, start-voting and reopen-staking previews only when publicCourt is verified', async () => {
    const enabled = makePublicTestDao(true);
    for (const action of ['pass-phase', 'draw', 'start-voting']) {
      const r = await reqJson(enabled.server, '/api/preview/case-action', { id: '1', account: ACCT, action });
      expect(r.status).toBe(200);
    }
    const reopenOk = await reqJson(enabled.server, '/api/preview/keeper-action', { account: ACCT, action: 'reopen-staking' });
    expect(reopenOk.status).toBe(200);

    const disabled = makePublicTestDao(false);
    const binding = await reqJson(disabled.server, '/api/signing-binding');
    expect(binding.status).toBe(200);
    expect(binding.json().capabilities).toBeUndefined();

    for (const action of ['pass-phase', 'draw', 'start-voting']) {
      const r = await reqJson(disabled.server, '/api/preview/case-action', { id: '1', account: ACCT, action });
      expect(r.status).toBe(422);
    }
    const reopenOff = await reqJson(disabled.server, '/api/preview/keeper-action', { account: ACCT, action: 'reopen-staking' });
    expect(reopenOff.status).toBe(403);
  });

  it('refuses signing-check for court progression intents when publicCourt is absent', async () => {
    const disabled = makePublicTestDao(false);
    for (const intent of [
      { kind: 'court.passPhase', phase: '0' },
      { kind: 'court.passPhase', phase: '1' },
      { kind: 'court.passPhase', phase: '2' },
      { kind: 'case.draw', actionId: '1', coreId: '1', iterations: '1' },
      { kind: 'case.startVoting', actionId: '1', coreId: '1' },
    ]) {
      const r = await reqJson(disabled.server, '/api/signing-check', { from: ACCT, intent });
      expect(r.status).toBe(403);
    }
  });

  it('surfaces explicit HTTP 422 messages for stake cap and pause errors', async () => {
    const { QueryFailure } = await import('../../src/web/profile.js');
    const cases = [
      ['stake-juror-cap', /maximum allowed per Keeper/],
      ['stake-total-cap', /remaining total stake capacity/],
      ['stake-paused', /currently paused/],
      ['stake-court-limit', /maximum number of courts/],
    ] as const;
    for (const [code, pattern] of cases) {
      const baseProfile = {
        ...parseProfile({
          HONEY_WEB_CHAIN_ID: '100',
          GNOSIS_RPC_URL: 'https://rpc.example.test',
          ONEHIVE_DAO_KERNEL: '0x7716e0dc6a5a2a8f9a4fcd261aa4f7eff13e072c',
          ONEHIVE_CONVICTION_VOTING: '0x7cd513d32d7bd7d9c52fbf96733d0e08e46b831a',
          ONEHIVE_DISPUTABLE_VOTING: '0xf47c3d5402bd1cc9c11d02ecc95b10c14683b9b4',
          ONEHIVE_AGREEMENT: '0x86917e6ee6ceee2992fccca0c1ba1c68bd287ded',
          HONEY_WEB_ADAPTER: '0x8def5098de8d160cb8fd1e7ef6576133ac5fca01',
          HONEY_WEB_ADAPTER_FROM_BLOCK: '49814595',
          HONEY_WEB_STAKE_COURT_ID: '1',
          HONEY_WEB_STAKE_CORE: CORE,
          HONEY_WEB_HONEY_TOKEN: TEST_HNY,
        }),
        verifiedTestDao: true,
        jurySimulation: true,
        source: 'chain' as const,
      };
      const failRun = async () => { throw new QueryFailure(code); };
      const srv = webServer(baseProfile, failRun, 'profile', 20000, {
        profile: baseProfile,
        run: failRun,
        verifiedBinding: {
          client: {} as PublicClient,
          deployment: { label: 'test-dao', chainId: 100, checkpoint: CHECKPOINT, contracts: { KeeperCore: { address: CORE } } } as never,
        },
      });
      const r = await reqJson(srv, '/api/preview/stake', { account: ACCT, target: '300' });
      expect(r.status).toBe(422);
      expect(r.json().error.code).toBe(code);
      expect(r.json().error.message).toMatch(pattern);
    }
  });
});

describe('public chain-100 test-dao court progression queries', () => {
  const RNG = '0xde6368512b66956144742461ecfa10639b12f443' as const;
  const RNG_CODE = '0x60016002' as Hex;
  const RNG_HASH = keccak256(RNG_CODE);
  const MODULE = '0x6666666666666666666666666666666666666666' as const;
  const BLOCK_HASH = ('0x' + 'a5'.repeat(32)) as Hex;

  function makeChain100CourtFixture(opts: {
    phase: 0 | 1 | 2;
    drawn?: number;
    disputesWithoutJurors?: bigint;
    randomnessReady?: boolean;
    withPin?: boolean;
    codeOverride?: Hex;
    blockTimestamp?: bigint;
    lastPeriodChange?: bigint;
  }) {
    const base = fixture({ chain: 100, partyEvidence: true, stakePhase: opts.phase === 2 ? 2 : 0 });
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
      ...(opts.withPin === false ? {} : { drawRng: RNG as Address, drawRngCodeHash: RNG_HASH }),
    };

    const stake: StakeDeps = {
      ...base.stake!,
      async chain() { return 100; },
      async block() { return { hash: BLOCK_HASH, number: 7654321n, timestamp: opts.blockTimestamp ?? 1760000000n }; },
      async call(tx, hash) {
        const to = tx.to.toLowerCase();
        if (tx.from) {
          if (to === fixtureCore.toLowerCase()) {
            const decoded = decodeFunctionData({ abi: coreAbi, data: tx.data });
            if (decoded.functionName === 'draw') return encodeFunctionResult({ abi: coreAbi, functionName: 'draw', result: 1n });
          }
          return '0x';
        }
        if (to === RNG.toLowerCase()) {
          const decoded = decodeFunctionData({ abi: blockhashRngAbi, data: tx.data });
          if (decoded.functionName === 'consumer') return encodeFunctionResult({ abi: blockhashRngAbi, functionName: 'consumer', result: MODULE });
          if (decoded.functionName === 'isRandomnessReady') return encodeFunctionResult({ abi: blockhashRngAbi, functionName: 'isRandomnessReady', result: opts.randomnessReady ?? false });
          if (decoded.functionName === 'getRandomnessReadyTimestamp') return encodeFunctionResult({ abi: blockhashRngAbi, functionName: 'getRandomnessReadyTimestamp', result: 1759999000n });
        }
        if (to === MODULE.toLowerCase()) {
          const decoded = decodeFunctionData({ abi: sortitionAbi, data: tx.data });
          if (decoded.functionName === 'core') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'core', result: fixtureCore });
          if (decoded.functionName === 'rng') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'rng', result: RNG });
          if (decoded.functionName === 'phase') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'phase', result: opts.phase });
          if (decoded.functionName === 'lastPhaseChange') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'lastPhaseChange', result: 1759990000n });
          if (decoded.functionName === 'minStakingTime') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'minStakingTime', result: 60n });
          if (decoded.functionName === 'disputesWithoutJurors') return encodeFunctionResult({ abi: sortitionAbi, functionName: 'disputesWithoutJurors', result: opts.disputesWithoutJurors ?? 0n });
        }
        if (to === fixtureCore.toLowerCase()) {
          const decoded = decodeFunctionData({ abi: coreAbi, data: tx.data });
          if (decoded.functionName === 'disputes') {
            return encodeFunctionResult({ abi: coreAbi, functionName: 'disputes', result: [5n, fixtureAdapter, 0, false, opts.lastPeriodChange ?? 1759990000n] });
          }
          if (decoded.functionName === 'arbitrationPauseGracePeriodEnd') {
            return encodeFunctionResult({ abi: coreAbi, functionName: 'arbitrationPauseGracePeriodEnd', result: 0n });
          }
          if (decoded.functionName === 'getRoundInfo' && opts.drawn !== undefined) {
            return encodeFunctionResult({
              abi: coreAbi,
              functionName: 'getRoundInfo',
              result: {
                disputeKitID: 1n,
                pnkAtStakePerJuror: 50n,
                totalFeesForJurors: 100n,
                nbVotes: 3n,
                repartitions: 0n,
                pnkPenalties: 0n,
                drawnJurors: Array.from({ length: opts.drawn }, () => ACCT),
                drawnJurorFromCourtIDs: Array.from({ length: opts.drawn }, () => 5n),
                sumFeeRewardPaid: 0n,
                sumPnkRewardPaid: 0n,
                feeToken: TOKENS.HNY,
                drawIterations: BigInt(opts.drawn),
                courtParamsIndex: 0n,
                __gap: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n] as const,
              },
            });
          }
        }
        if (to === fixtureKit.toLowerCase()) return base.stake!.call(tx, hash);
        return base.stake!.call(tx, hash);
      },
    };
    const drawCode = async (address: string, hash: string) =>
      address.toLowerCase() === RNG.toLowerCase() && hash === BLOCK_HASH ? (opts.codeOverride ?? RNG_CODE) : undefined;
    const origReadContract = base.client.readContract.bind(base.client);
    const client = {
      ...base.client,
      readContract: (async (args: Parameters<typeof origReadContract>[0]) => {
        if (args.functionName === 'getJurorLeftoverPNK') return 0n;
        return origReadContract(args);
      }) as typeof base.client.readContract,
    };
    return { p, deps: { client, index: base.index, stake, drawCode } };
  }

  it('allows pass-phase (0->1, 1->2), draw, and start-voting on chain 100 when drawRng matches', async () => {
    const p0 = makeChain100CourtFixture({ phase: 0, drawn: 0, disputesWithoutJurors: 1n });
    const q0 = await query(p0.p, { op: 'case-actions', input: { id: '21', account: fixtureActor } }, p0.deps) as { actions: string[]; draw: { step: string; from?: number } };
    expect(q0.actions).toContain('pass-phase');
    expect(q0.draw).toMatchObject({ step: 'pass-phase', from: 0 });
    const prev0 = await query(p0.p, { op: 'case-action-preview', input: { id: '21', account: fixtureActor, action: 'pass-phase' } }, p0.deps) as { submitted: boolean; tx: { chainId: number; to: string } };
    expect(prev0.submitted).toBe(false);
    expect(prev0.tx).toMatchObject({ chainId: 100, to: MODULE });

    const p1 = makeChain100CourtFixture({ phase: 1, drawn: 0, randomnessReady: true });
    const q1 = await query(p1.p, { op: 'case-actions', input: { id: '21', account: fixtureActor } }, p1.deps) as { actions: string[]; draw: { step: string; from?: number } };
    expect(q1.actions).toContain('pass-phase');
    expect(q1.draw).toMatchObject({ step: 'pass-phase', from: 1 });
    await expect(query(p1.p, { op: 'case-action-preview', input: { id: '21', account: fixtureActor, action: 'pass-phase' } }, p1.deps)).resolves.toMatchObject({ submitted: false, tx: { chainId: 100, to: MODULE } });

    const p2 = makeChain100CourtFixture({ phase: 2, drawn: 0 });
    const q2 = await query(p2.p, { op: 'case-actions', input: { id: '21', account: fixtureActor } }, p2.deps) as { actions: string[]; draw: { step: string } };
    expect(q2.actions).toContain('draw');
    expect(q2.draw).toMatchObject({ step: 'draw' });
    await expect(query(p2.p, { op: 'case-action-preview', input: { id: '21', account: fixtureActor, action: 'draw' } }, p2.deps)).resolves.toMatchObject({ submitted: false, tx: { chainId: 100, to: fixtureCore } });

    const p3 = makeChain100CourtFixture({ phase: 2, drawn: 3, lastPeriodChange: 1759990000n, blockTimestamp: 1760000000n });
    const q3 = await query(p3.p, { op: 'case-actions', input: { id: '21', account: fixtureActor } }, p3.deps) as { actions: string[]; draw: { step: string } };
    expect(q3.actions).toContain('start-voting');
    expect(q3.draw).toMatchObject({ step: 'start-voting' });
    await expect(query(p3.p, { op: 'case-action-preview', input: { id: '21', account: fixtureActor, action: 'start-voting' } }, p3.deps)).resolves.toMatchObject({ submitted: false, tx: { chainId: 100, to: fixtureCore } });
  });

  it('fails closed on chain 100 case-actions when drawRng is unpinned or code hash mismatches', async () => {
    const unpinned = makeChain100CourtFixture({ phase: 0, drawn: 0, disputesWithoutJurors: 1n, withPin: false });
    const qUnpinned = await query(unpinned.p, { op: 'case-actions', input: { id: '21', account: fixtureActor } }, unpinned.deps) as { actions: string[]; draw: { step: string; reason?: string } };
    expect(qUnpinned.actions).not.toContain('pass-phase');
    expect(qUnpinned.draw).toMatchObject({ step: 'unsupported', reason: 'randomness-unpinned' });
    await expect(query(unpinned.p, { op: 'case-action-preview', input: { id: '21', account: fixtureActor, action: 'pass-phase' } }, unpinned.deps)).rejects.toMatchObject({ code: 'case-action-not-ready' });

    const badHash = makeChain100CourtFixture({ phase: 1, drawn: 0, randomnessReady: true, codeOverride: '0x60016003' });
    const qBad = await query(badHash.p, { op: 'case-actions', input: { id: '21', account: fixtureActor } }, badHash.deps) as { actions: string[]; draw: { step: string; reason?: string } };
    expect(qBad.actions).not.toContain('pass-phase');
    expect(qBad.draw).toMatchObject({ step: 'unsupported', reason: 'randomness-unpinned' });
    await expect(query(badHash.p, { op: 'case-action-preview', input: { id: '21', account: fixtureActor, action: 'pass-phase' } }, badHash.deps)).rejects.toMatchObject({ code: 'case-action-not-ready' });
  });

  it('allows keeper reopen discovery and preview on chain 100 only when drawRng matches', async () => {
    const ok = makeChain100CourtFixture({ phase: 2, disputesWithoutJurors: 0n });
    const kOk = await query(ok.p, { op: 'keeper', account: fixtureActor, reopen: true }, ok.deps) as { reopen: { action: string; available: boolean; phase: number } | null };
    expect(kOk.reopen).toMatchObject({ action: 'reopen-staking', available: true, phase: 2 });
    const prev = await query(ok.p, { op: 'keeper-reopen-preview', input: { account: fixtureActor, action: 'reopen-staking' } }, ok.deps) as { phase: { from: string; to: string }; intent: { kind: string; phase: string }; tx: { chainId: number; to: string } };
    expect(prev).toMatchObject({
      phase: { from: '2', to: '0' },
      intent: { kind: 'court.passPhase', phase: '2' },
      tx: { chainId: 100, to: MODULE },
    });

    const unpinned = makeChain100CourtFixture({ phase: 2, disputesWithoutJurors: 0n, withPin: false });
    const kUnpinned = await query(unpinned.p, { op: 'keeper', account: fixtureActor, reopen: true }, unpinned.deps) as { reopen: unknown };
    expect(kUnpinned.reopen).toBeNull();
    await expect(query(unpinned.p, { op: 'keeper-reopen-preview', input: { account: fixtureActor, action: 'reopen-staking' } }, unpinned.deps)).rejects.toMatchObject({ code: 'stake-not-ready' });

    const badHash = makeChain100CourtFixture({ phase: 2, disputesWithoutJurors: 0n, codeOverride: '0x60016003' });
    const kBad = await query(badHash.p, { op: 'keeper', account: fixtureActor, reopen: true }, badHash.deps) as { reopen: unknown };
    expect(kBad.reopen).toBeNull();
    await expect(query(badHash.p, { op: 'keeper-reopen-preview', input: { account: fixtureActor, action: 'reopen-staking' } }, badHash.deps)).rejects.toMatchObject({ code: 'stake-not-ready' });
  });
});
