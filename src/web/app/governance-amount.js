export function formatGovernanceAmount(value, token, formatExactAmount) {
  const raw = String(value ?? '');
  if (!/^\d+$/.test(raw) || !token || !['HNY', 'DEMOHNY'].includes(token.symbol) || !Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 255)
    return formatExactAmount(value, token);
  const n = BigInt(raw), scale = 10n ** BigInt(token.decimals);
  const cents = (n * 100n + scale / 2n) / scale;
  if (n > 0n && cents === 0n) return { text: '<0.01 ' + token.symbol, title: '' };
  const whole = (cents / 100n).toLocaleString('en-US');
  const fraction = (cents % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return { text: whole + (fraction ? '.' + fraction : '') + ' ' + token.symbol, title: '' };
}

/** The value column of the support row: the amount, or the change from the current amount. */
export function supportChange(current, selected, symbol, pretty, exact) {
  if (selected === current) return {text:`${pretty(current)} ${symbol}`, title:`${exact(current)} ${symbol}`};
  const next = selected == null ? '—' : pretty(selected);
  const nextExact = selected == null ? '—' : exact(selected);
  return {text:`${pretty(current)} → ${next} ${symbol}`, title:`${exact(current)} → ${nextExact} ${symbol}`};
}

const wholeNumber = value => /^\d+$/.test(String(value ?? ''));

/**
 * Support a funding proposal has to hold to pass, in raw units. It is the minimum the proposal read
 * already reports: current support plus the extra still needed, or the needed share of the
 * effective supply once that support is there. Null when the read gives no threshold.
 */
export function neededSupportRaw({stakedTokens, extraSupportNeeded, neededShare, effectiveSupplyRaw}) {
  if (typeof neededShare !== 'number' || !Number.isFinite(neededShare) || neededShare < 0) return null;
  if (wholeNumber(extraSupportNeeded) && BigInt(extraSupportNeeded) > 0n) return wholeNumber(stakedTokens) ? BigInt(stakedTokens) + BigInt(extraSupportNeeded) : null;
  if (!wholeNumber(effectiveSupplyRaw)) return null;
  // Scale the share to an integer first, so large raw supplies keep their precision.
  return BigInt(Math.round(neededShare * 1e12)) * BigInt(effectiveSupplyRaw) / 10n ** 12n;
}

/**
 * How long new support takes to count nearly in full (nine tenths), from the same decay the
 * pass estimate uses and five-second blocks. Empty when the decay cannot be read.
 */
export function supportBuildTime(decay, base) {
  if (!wholeNumber(decay) || !wholeNumber(base) || BigInt(base) === 0n) return '';
  const alpha = Number(BigInt(decay)) / Number(BigInt(base));
  if (!(alpha > 0 && alpha < 1)) return '';
  const days = Math.log(0.1) / Math.log(alpha) * 5 / 86400;
  if (days < 0.5) return 'less than a day';
  const rounded = Math.max(1, Math.round(days));
  return rounded >= 6 && rounded <= 8 ? 'about a week' : `about ${rounded} ${rounded === 1 ? 'day' : 'days'}`;
}
