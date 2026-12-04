import { expect, it } from 'vitest';
// @ts-expect-error Browser ES module.
import { confirmationChange } from '../../src/web/app/confirmation.js';
const token = {symbol:'DEMOHNY',decimals:0};
const format = (amount:string) => ({text:amount + ' DEMOHNY'});
it('confirms the same values at a later block and time', () => {
  const original = {block:'1',blockHash:'a',timestamp:'20',tx:{simulation:{blockNumber:'1'}},applicationBond:'10',token};
  expect(confirmationChange(original,{...original,block:'4',blockHash:'b',timestamp:'35',tx:{simulation:{blockNumber:'4'}}},format)).toBe('');
});
it('requires a second confirmation with the exact new deposit', () => {
  expect(confirmationChange({applicationBond:'10',token},{applicationBond:'12',token},format)).toBe('The application deposit changed to 12 DEMOHNY. Check the new amount and confirm again.');
});
it('silently refreshes sufficient funds and asks again below the amount needed', () => {
  const state = (balanceRaw:string) => ({walletBalance:{balanceRaw,token},tx:{intent:{kind:'conviction.stake',amount:'10'}}});
  expect(confirmationChange(state('20'),state('10'),format)).toBe('');
  expect(confirmationChange(state('20'),state('9'),format)).toContain('wallet balance changed to 9 DEMOHNY');
  expect(confirmationChange({allowanceRaw:'20',token},{allowanceRaw:'10',token},format,10n)).toBe('');
  expect(confirmationChange({allowanceRaw:'20',token},{allowanceRaw:'9',token},format,10n)).toContain('allowance changed to 9');
  expect(confirmationChange({allowanceRaw:'2',token},{allowanceRaw:'3',token},format,10n)).toBe('');
});

it('asks the member to check a changed common pool balance on funding proposals', () => {
  const previous = {pool:{balance:'100',maximum:'20',...token},block:'1'};
  const current = {pool:{balance:'99',maximum:'19',...token},block:'4'};
  expect(confirmationChange(previous,current,format,0n,1n)).toBe('');
  expect(confirmationChange(previous,current,format,0n,20n)).toBe('Your request now exceeds the common pool limit of 19 DEMOHNY. Check your request before continuing.');
});
it('names a changed proposal deposit when asking for review again', () => {
  const previous = {collateralRaw:'10',tx:{display:{amounts:[{label:'Collateral at risk',value:'10 DEMOHNY'}]}}};
  const current = {collateralRaw:'12',tx:{display:{amounts:[{label:'Collateral at risk',value:'12 DEMOHNY'}]}}};
  expect(confirmationChange(previous,current,format)).toBe('The deposit changed to 12 DEMOHNY. Check the new amount and confirm again.');
});
