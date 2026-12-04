import { accountConviction, convictionAfter, convictionDisplay } from '@1hive/honey-sdk/conviction-math';

/** Build the display from one pinned proposal snapshot. Missing history never becomes personal conviction. */
export function proposalConvictionDisplay(data: { requestedAmount: string; stableRequestAmount: boolean; convictionLast: string; blockLast: string; stakedTokens: string; status: string }, parameters: { poolBalanceRaw: string; effectiveSupplyRaw: string; decay: string; maxRatio: string; weight: string; base: string } | null, block: string, history: readonly { blockNumber: string; stakeAfterRaw: string }[] | null, paused: boolean) {
  if (!parameters) return null;
  try {
    const base = BigInt(parameters.base), decay = BigInt(parameters.decay);
    const alpha = Number(decay) / Number(base);
    const lastBlock = BigInt(data.blockLast), snapshotBlock = BigInt(block);
    if (lastBlock > snapshotBlock) return null;
    const endBlock = paused || data.status !== 'Active' ? lastBlock : snapshotBlock;
    const elapsed = Number(endBlock - lastBlock);
    const projected = convictionAfter(alpha, Number(BigInt(data.convictionLast)), Number(BigInt(data.stakedTokens)), elapsed);
    const current = BigInt(Math.round(projected));
    let account: bigint | undefined;
    if (history && history.every(h => BigInt(h.blockNumber) <= endBlock)) {
      const changes = history.map(h => ({ block: Number(BigInt(h.blockNumber)), stake: Number(BigInt(h.stakeAfterRaw)) }));
      account = BigInt(Math.round(accountConviction(alpha, changes, Number(endBlock))));
      if (account > current) account = undefined; // Rounding or incomplete state: omit rather than invent a segment.
    }
    const result = convictionDisplay({ requested: data.stableRequestAmount ? 0n : BigInt(data.requestedAmount), funds: BigInt(parameters.poolBalanceRaw), effectiveSupply: BigInt(parameters.effectiveSupplyRaw), decay, maxRatio: BigInt(parameters.maxRatio), weight: BigInt(parameters.weight), base, currentConviction: current, totalStaked: BigInt(data.stakedTokens), ...(account === undefined ? {} : { accountConviction: account }), paused });
    return { ...result, outcome: (!paused && data.status !== 'Active') || (data.stableRequestAmount && result.outcome === 'signalling') ? 'unknown' as const : result.outcome, extraSupportNeeded: result.extraSupportNeeded?.toString() ?? null };
  } catch { return null; }
}
