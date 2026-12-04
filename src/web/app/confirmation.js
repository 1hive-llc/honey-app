// Block metadata describes where a read happened. A member confirms its contents.
const observationMetadata = new Set(['block', 'blockHash', 'blockNumber', 'timestamp', 'observedTimestamp', 'gas', 'simulation']);

function contents(value) {
  if (Array.isArray(value)) return value.map(contents);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().filter(key => !observationMetadata.has(key)).map(key => [key, contents(value[key])]));
}

const amountNames = {
  requestedAmount: 'requested amount', claimableRaw: 'available deposit', applicationBond: 'application deposit', challengeBond: 'challenge deposit', responseBond: 'defense deposit',
  feeBalance: 'fee pool balance', feeCost: 'fee', available: 'available deposit', balance: 'balance', balanceRaw: 'balance',
  allowance: 'allowance', allowanceRaw: 'allowance', collateralRaw: 'collateral', totalDebitRaw: 'total deposit',
  challengerCollateralRaw: 'collateral', arbitratorFeeRaw: 'fee', submitterFeeRaw: 'fee',
  accountAfterRaw: 'amount of support', totalAfterRaw: 'total support', currentStakeRaw: 'stake', minimumStakeRaw: 'minimum stake'
};

// Only the portion needed by this step affects whether the member can proceed.
export function requiredBalance(response, terms = {}) {
  const intent = response.tx?.intent;
  if (intent?.kind === 'agreement.approveAndStake' || intent?.kind === 'agreement.stakeCollateral') return BigInt(intent.amount);
  const funded = response.tx?.fundingIntent ?? intent;
  if (funded?.kind === 'keeper.stake') {
    const delta = BigInt(funded.target) - BigInt(terms.currentStakeRaw ?? response.currentStakeRaw ?? '0');
    return delta > 0n ? delta : 0n;
  }
  if (funded?.kind === 'agreement.challenge') return BigInt(response.totalDebitRaw ?? terms.totalDebitRaw ?? '0');
  if (funded?.kind === 'agreement.dispute') return BigInt(response.submitterFeeRaw ?? terms.submitterFeeRaw ?? '0');
  if (['conviction.stake','identity.deposit','identity.fundFee','agreement.stakeCollateral'].includes(funded?.kind))
    return BigInt(funded.amount);
  return intent?.kind === 'token.approve' ? BigInt(intent.amount) : 0n;
}

function relevant(value, needed, requestRaw) {
  // The quote contains configuration for other actions. A preview already has a
  // checked intent, token amounts, and a separate observation for its own form.
  const copy = value.tx ? {
    tx: value.tx, walletBalance: value.walletBalance, support: value.support, step: value.step,
    collateralRaw: value.collateralRaw, sequence: value.sequence, delivery: value.delivery
  } : {...value};
  for (const key of ['balanceRaw','balance','allowanceRaw','allowance']) {
    if (!/^\d+$/.test(copy[key])) continue;
    const amount = BigInt(copy[key]);
    if (amount >= needed) copy[key] = 'sufficient';
    else if (amount === 0n && key.startsWith('allowance')) copy[key] = 'no allowance';
    else copy[key] = 'insufficient';
  }
  if (copy.pool && requestRaw !== undefined && /^\d+$/.test(copy.pool.maximum)) {
    const coversRequest = BigInt(copy.pool.maximum) >= requestRaw;
    copy.pool = {...copy.pool, balance:coversRequest, maximum:coversRequest};
  }
  if (copy.walletBalance) copy.walletBalance = relevant(copy.walletBalance, needed);
  return copy;
}

export function confirmationChange(previous, current, format, needed = requiredBalance(previous), requestRaw) {
  const a = relevant(previous, needed, requestRaw), b = relevant(current, needed, requestRaw);
  if (JSON.stringify(contents(a)) === JSON.stringify(contents(b))) return '';
  if (previous.collateralRaw !== undefined && current.collateralRaw !== undefined && previous.collateralRaw !== current.collateralRaw) {
    const amount = current.tx?.display?.amounts?.find(item => /collateral at risk|deposit/i.test(item.label))?.value;
    return amount ? 'The deposit changed to ' + amount + '. Check the new amount and confirm again.' : 'The deposit changed. Check the new amount and confirm again.';
  }
  if (current.pool && a.pool?.balance !== b.pool?.balance) {
    if (typeof b.pool.balance === 'boolean') {
      const limit = format(current.pool.maximum, current.pool).text;
      return b.pool.balance
        ? 'Your request now fits within the common pool limit of ' + limit + '. Confirm again to continue.'
        : 'Your request now exceeds the common pool limit of ' + limit + '. Check your request before continuing.';
    }
    return 'The common pool balance changed to ' + format(current.pool.balance, current.pool).text + '. Check the new amount and confirm again.';
  }
  for (const [field, name] of Object.entries(amountNames)) {
    const after = current.support ?? current;
    if ((a.support ?? a)[field] !== (b.support ?? b)[field] && after[field] !== undefined && after.token) {
      return 'The ' + name + ' changed to ' + format(after[field], after.token).text + '. Check the new amount and confirm again.';
    }
  }
  if (current.walletBalance && a.walletBalance?.balanceRaw !== b.walletBalance.balanceRaw) {
    const {balanceRaw,token} = current.walletBalance;
    return 'Your wallet balance changed to ' + format(balanceRaw,token).text + '. Check the new amount and confirm again.';
  }
  const previousAmounts = previous.tx?.display?.amounts ?? [];
  for (const item of current.tx?.display?.amounts ?? []) {
    if (!previousAmounts.some(old => old.label === item.label && old.value === item.value))
      return 'The ' + item.label.toLowerCase() + ' changed to ' + item.value + '. Check the new amount and confirm again.';
  }
  return 'The action details changed. Check the updated details before confirming again.';
}
