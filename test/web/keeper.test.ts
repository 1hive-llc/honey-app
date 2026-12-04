import { decodeFunctionData, encodeFunctionResult, type Abi, type Address, type Hex } from 'viem';
import { expect, it, vi } from 'vitest';
import { coreAbi, courtParamsEnd, readHiddenVotes, sortitionAbi } from '@1hive/honey-sdk/kleros-abis';
import { queryKeeperAction } from '@1hive/honey-sdk/web/keeper';
import type { StakeDeps } from '@1hive/honey-sdk/web/stake';
import { actor, adapter, core, profile } from './fixture.js';

const module = '0x1234000000000000000000000000000000001234' as Address;
const hash = ('0x' + 'ab'.repeat(32)) as Hex;
const p = { ...profile, stake: { core: core as Address, courtId: '1' } };
const times = [120n, 120n, 120n, 120n];

it('reads the newest ruling mode and rejects an ambiguous end to the settings', async () => {
  const read = (failure: unknown) => readHiddenVotes(async index => {
    if (index > 1n) throw failure;
    return { hiddenVotes: index === 1n, timesPerPeriod: times };
  }, async () => times);
  await expect(read({ data: courtParamsEnd })).resolves.toBe(true);
  await expect(read(new Error('transport unavailable'))).resolves.toBeNull();
});

function rpc({ amount = 10n, phase = 0, moduleCore = core as Address } = {}) {
  const block = vi.fn(async () => ({ hash, number: 12n, timestamp: 40n }));
  const blockByHash = vi.fn(async () => ({ hash, number: 11n, timestamp: 39n }));
  const call = vi.fn<StakeDeps['call']>(async (tx, pinned) => {
    expect(pinned).toBe(hash);
    const abi: Abi = tx.to === core ? coreAbi : sortitionAbi;
    const { functionName, args } = decodeFunctionData({ abi, data: tx.data });
    if (functionName === 'withdrawLeftoverPNK' || functionName === 'executeDelayedStakes') {
      expect(tx).toMatchObject({ from: actor, to: module });
      expect(args).toEqual(functionName === 'withdrawLeftoverPNK' ? [actor] : [16n]);
      return '0x';
    }
    const fields: Record<string, unknown> = {
      sortitionModule: module, pinakion: p.honey, core: moduleCore, getJurorLeftoverPNK: amount,
      phase, delayedStakeReadIndex: 1n, delayedStakeWriteIndex: 20n
    };
    return encodeFunctionResult({ abi, functionName, result: fields[functionName] });
  });
  return { block, blockByHash, chain: async () => p.chainId, call };
}

it('pins collect to the requested block and the module named by the Keeper core', async () => {
  const client = rpc();
  await expect(queryKeeperAction(p, { account: actor, action: 'collect', blockHash: hash }, client))
    .resolves.toMatchObject({ block: '11', blockHash: hash, collectRaw: '10', tx: { from: actor, to: module } });
  expect(client.blockByHash).toHaveBeenCalledWith(hash);
  expect(client.block).not.toHaveBeenCalled();
});

it('refuses an unconfirmed snapshot, empty collection, changed module and closed queue phase', async () => {
  const collect = { account: actor, action: 'collect' } as const;
  await expect(queryKeeperAction(p, { ...collect, blockHash: ('0x' + 'bc'.repeat(32)) as Hex }, rpc())).rejects.toMatchObject({ code: 'unavailable' });
  await expect(queryKeeperAction(p, collect, rpc({ amount: 0n }))).rejects.toMatchObject({ code: 'stake-not-ready' });
  await expect(queryKeeperAction(p, collect, rpc({ moduleCore: adapter }))).rejects.toMatchObject({ code: 'unavailable' });
  await expect(queryKeeperAction(p, { account: actor, action: 'apply-waiting' }, rpc({ phase: 1 }))).rejects.toMatchObject({ code: 'stake-not-ready' });
});

it('limits a waiting batch to 16 queue entries', async () => {
  await expect(queryKeeperAction(p, { account: actor, action: 'apply-waiting' }, rpc()))
    .resolves.toMatchObject({ iterations: '16' });
});
