import {describe,it,expect} from 'vitest';
import {reconciledSupporterCount,reconciledCandidateCount} from '../../src/web/queries.js';
const a='0x1111111111111111111111111111111111111111' as const, b='0x2222222222222222222222222222222222222222' as const;
const event=(account:typeof a|typeof b,amount:bigint,added:boolean,logIndex:number)=>({account,amount,added,logIndex,proposalId:1n,blockNumber:10n});
describe('reconciled supporter count',()=>{
 it('counts only current positive allocations when the full event sum matches the chain total',()=>{
  const logs=[event(a,10n,true,0),event(b,5n,true,1),event(a,10n,false,2)];
  expect(reconciledSupporterCount(logs,1n,5n)).toBe(1);
  expect(reconciledSupporterCount(logs,1n,6n)).toBeNull();
 });
 it('requires snapshot allocations to account for the full total',()=>{
  expect(reconciledCandidateCount([0n,4n,6n],10n)).toBe(2);
  expect(reconciledCandidateCount([0n,4n],10n)).toBeNull();
  expect(reconciledCandidateCount(Array(65).fill(0n),0n)).toBeNull();
 });
 it('refuses incomplete or duplicated history',()=>{
  expect(reconciledSupporterCount([event(a,1n,false,0)],1n,0n)).toBeNull();
  expect(reconciledSupporterCount([event(a,1n,true,0),event(b,1n,true,0)],1n,2n)).toBeNull();
 });
});
