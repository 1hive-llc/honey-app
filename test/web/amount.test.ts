import { describe, expect, it } from 'vitest';
import { formatAmount as formatExactAmount } from '@1hive/honey-sdk/format-amount';
import { formatGovernanceAmount, neededSupportRaw, supportBuildTime, supportChange } from '../../src/web/app/governance-amount.js';
const formatAmount = (value: string, token: {symbol: string; decimals: number} | null) => formatGovernanceAmount(value, token, formatExactAmount);

describe('token display', () => {
  const hny = { symbol: 'HNY', decimals: 18 };
  it('formats exact integer amounts without floating point', () => {
    expect(formatAmount('0', hny).text).toBe('0 HNY');
    expect(formatAmount('250000000000000000000', hny).text).toBe('250 HNY');
    expect(formatAmount('1000000000000000000000', {symbol:'DEMOHNY',decimals:18}).text).toBe('1,000 DEMOHNY');
    expect(formatAmount('1500000000000000000', hny).text).toBe('1.5 HNY');
    expect(formatAmount('1234567890123456789000000', hny).text).toBe('1,234,567.89 HNY');
    expect(formatAmount('97824755808834051448085', {symbol:'DEMOHNY',decimals:18}).text).toBe('97,824.76 DEMOHNY');
    expect(formatAmount('1935660788898562592594', {symbol:'DEMOHNY',decimals:18}).text).toBe('1,935.66 DEMOHNY');
    expect(formatAmount('1', hny).text).toBe('<0.01 HNY');
    expect(formatExactAmount('1234567890123456789000000', hny).text).toBe('1,234,567.890123 HNY');
    expect(formatAmount('123456', { symbol: 'ABC', decimals: 2 }).text).toBe('1,234.56 ABC');
    expect(formatAmount('42', { symbol: 'ABC', decimals: 0 }).text).toBe('42 ABC');
  });
  it('labels unknown units and retains the exact raw value', () => {
    expect(formatAmount('1234567', null)).toEqual({ text: 'Unavailable', title: '' });
  });
});

describe('support change line', () => {
  const pretty = (n:bigint) => formatAmount(String(n), {symbol:'DEMOHNY',decimals:18}).text.replace(' DEMOHNY','');
  const exact = (n:bigint) => (n / 10n**18n).toString();
  it('shows the amount when unchanged and a transition only when changed', () => {
    const ten=10n**19n, twenty=2n*ten;
    expect(supportChange(ten,ten,'DEMOHNY',pretty,exact)).toEqual({text:'10 DEMOHNY',title:'10 DEMOHNY'});
    expect(supportChange(ten,twenty,'DEMOHNY',pretty,exact).text).toBe('10 → 20 DEMOHNY');
    expect(supportChange(ten,null,'DEMOHNY',pretty,exact).text).toBe('10 → — DEMOHNY');
  });
});

describe('needed to pass figure', () => {
  const unit = 10n**18n;
  it('adds the reported extra support to the support already there', () => {
    expect(neededSupportRaw({stakedTokens:String(724n*unit),extraSupportNeeded:String(35n*unit),neededShare:.044,effectiveSupplyRaw:String(17250n*unit)})).toBe(759n*unit);
  });
  it('uses the needed share of the effective supply once support is enough', () => {
    expect(neededSupportRaw({stakedTokens:String(774n*unit),extraSupportNeeded:'0',neededShare:.044,effectiveSupplyRaw:String(17250n*unit)})).toBe(759n*unit);
  });
  it('gives no figure when the read has no threshold or supply', () => {
    expect(neededSupportRaw({stakedTokens:'1',extraSupportNeeded:null,neededShare:null,effectiveSupplyRaw:'10'})).toBeNull();
    expect(neededSupportRaw({stakedTokens:'1',extraSupportNeeded:'0',neededShare:.04,effectiveSupplyRaw:undefined})).toBeNull();
    expect(neededSupportRaw({stakedTokens:undefined,extraSupportNeeded:'5',neededShare:.04,effectiveSupplyRaw:'10'})).toBeNull();
  });
});

describe('time for support to count', () => {
  it('derives the period from the decay', () => {
    expect(supportBuildTime('9999799','10000000')).toBe('about a week');
    expect(supportBuildTime('99998','100000')).toBe('about a week');
    expect(supportBuildTime('9999','10000')).toBe('about 1 day');
    expect(supportBuildTime('999990','1000000')).toBe('about 13 days');
    expect(supportBuildTime('9','10')).toBe('less than a day');
  });
  it('gives no period when the decay cannot be read', () => {
    expect(supportBuildTime(undefined,'10')).toBe('');
    expect(supportBuildTime('10','10')).toBe('');
    expect(supportBuildTime('0','10')).toBe('');
  });
});
