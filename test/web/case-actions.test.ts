import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeFunctionResult, type Abi, type Address } from 'viem';
import { coreAbi, adapterAbi, classicAbi } from '@1hive/honey-sdk/kleros-abis';
import { agreementAbi, agreementResolutionAbi } from '@1hive/honey-sdk/abis/agreement';
import { ONEHIVE } from '@1hive/honey-sdk/onehive/addresses';
import { queryCaseActions, type CaseAction } from '@1hive/honey-sdk/web/case-actions';
import type { StakeDeps } from '@1hive/honey-sdk/web/stake';
import { actor, adapter, core, fixture, kit, profile } from './fixture.js';

const p = {...profile, stake:{core:core as Address,courtId:'5'},contracts:{agreement:ONEHIVE.AGREEMENT,conviction:ONEHIVE.CONVICTION_VOTING}};
const input = {id:'21',account:actor} as const;
function setup(period = 2, ruled = false, options: {badReverse?:boolean; roundCount?:bigint; badSeatCount?:boolean; badArbitrator?:boolean; failSimulation?:boolean; repartitions?:bigint; coherent?:bigint; resolved?:boolean; badRuling?:boolean; terminalState?:number} = {}) {
  const base = fixture({stakePhase:0,ruled,...(options.badReverse === undefined ? {} : {badReverse:options.badReverse}),...(options.roundCount === undefined ? {} : {roundCount:options.roundCount})}).stake!;
  const calls: {to:Address;name:string;args:readonly unknown[]|undefined}[] = [];
  const rpc:StakeDeps = {...base, async call(tx,hash) {
    if (tx.from) {
      const abi:Abi = tx.to.toLowerCase() === core.toLowerCase() ? coreAbi : agreementResolutionAbi;
      const decoded = decodeFunctionData({abi,data:tx.data});
      calls.push({to:tx.to,name:decoded.functionName,args:decoded.args});
      if (options.failSimulation) throw Error('synthetic revert');
      return '0x';
    }
    if (options.resolved && tx.to.toLowerCase() === ONEHIVE.AGREEMENT.toLowerCase()) {
      const decoded = decodeFunctionData({abi:[...agreementAbi,...agreementResolutionAbi],data:tx.data});
      if (decoded.functionName === 'getAction' || decoded.functionName === 'getChallenge') {
        const {decodeFunctionResult} = await import('viem');
        const original = await base.call(tx,hash);
        if (decoded.functionName === 'getAction') { const v = decodeFunctionResult({abi:agreementAbi,functionName:'getAction',data:original}); return encodeFunctionResult({abi:agreementAbi,functionName:'getAction',result:[...v.slice(0,5),true,...v.slice(6,8),false] as unknown as typeof v}); }
        const v = decodeFunctionResult({abi:agreementAbi,functionName:'getChallenge',data:original}); return encodeFunctionResult({abi:agreementAbi,functionName:'getChallenge',result:[...v.slice(0,5),options.terminalState ?? 4,...v.slice(6,9),options.badRuling ? 0n : 3n] as unknown as typeof v});
      }
    }
    if (tx.to.toLowerCase() === kit.toLowerCase()) {
      const decoded = decodeFunctionData({abi:classicAbi,data:tx.data});
      if (decoded.functionName === 'getCoherentCount') return encodeFunctionResult({abi:classicAbi,functionName:'getCoherentCount',result:options.coherent ?? 1n});
    }
    if (tx.to.toLowerCase() === core.toLowerCase()) {
      const decoded = decodeFunctionData({abi:coreAbi,data:tx.data});
      if (decoded.functionName === 'disputes') return encodeFunctionResult({abi:coreAbi,functionName:'disputes',result:[5n,(options.badArbitrator ? actor : adapter) as Address,period,ruled,3n]});
      if (decoded.functionName === 'getRoundInfo' && (options.badSeatCount || options.repartitions !== undefined)) {
        const original = await base.call(tx,hash);
        const { decodeFunctionResult } = await import('viem');
        const round = decodeFunctionResult({abi:coreAbi,functionName:'getRoundInfo',data:original});
        return encodeFunctionResult({abi:coreAbi,functionName:'getRoundInfo',result:{...round,nbVotes:options.badSeatCount ? 4n : round.nbVotes,repartitions:options.repartitions ?? round.repartitions}});
      }
      if (decoded.functionName === 'currentRuling') return encodeFunctionResult({abi:coreAbi,functionName:'currentRuling',result:[1n,false,false]});
    }
    return base.call(tx,hash);
  }};
  return {rpc,calls};
}

describe('local Disputes case action previews', () => {
  it.each([
    [2, false, 'open-appeal', 'passPeriod', [0n]],
    [3, false, 'close-appeal', 'passPeriod', [0n]],
    [4, false, 'settle-rewards', 'execute', [0n,0n,7n]],
    [4, false, 'deliver-ruling', 'executeRuling', [0n]],
  ] as const)('simulates %s %s as %s', async (period,ruled,action,name,args) => {
    const {rpc,calls} = setup(period,ruled);
    const quote = await queryCaseActions(p,input,rpc);
    expect(quote.actions).toContain(action);
    const result = await queryCaseActions(p,{...input,action,blockHash:quote.blockHash},rpc);
    expect(result).toMatchObject({submitted:false,tx:{from:actor,to:core,chainId:31337}});
    expect(calls).toEqual([{to:core,name,args}]);
  });
  it('offers rewards after delivery only until all iterations are complete', async () => {
    expect((await queryCaseActions(p,input,setup(4,true,{repartitions:5n}).rpc)).actions).toContain('settle-rewards');
    expect((await queryCaseActions(p,input,setup(4,false,{repartitions:6n}).rpc)).actions).not.toContain('settle-rewards');
    expect((await queryCaseActions(p,input,setup(4,false,{repartitions:3n,coherent:0n}).rpc)).actions).not.toContain('settle-rewards');
  });
  it('offers remaining rewards after Agreement resolution', async () => {
    expect((await queryCaseActions(p,input,setup(4,true,{resolved:true,repartitions:5n}).rpc)).actions).toEqual(['settle-rewards']);
  });
  it('refuses contradictory resolved challenges', async () => {
    for (const ruled of [false,true]) await expect(queryCaseActions(p,input,setup(4,ruled,{resolved:true,badRuling:true}).rpc)).rejects.toMatchObject({code:'case-action-not-ready'});
  });
  it.each([1,3,5])('refuses terminal state %s contradicting the ruling', async terminalState => {
    await expect(queryCaseActions(p,input,setup(4,true,{resolved:true,terminalState}).rpc)).rejects.toMatchObject({code:'case-action-not-ready'});
  });
  it('refuses a wallet tip missing from the app RPC', async () => {
    const {rpc} = setup();
    const atBlockHash = ('0x' + 'bb'.repeat(32)) as `0x${string}`;
    await expect(queryCaseActions(p,{...input,atBlockHash},{...rpc,blockByHash:async () => {throw Error('missing');}})).rejects.toMatchObject({code:'unavailable'});
  });
  it('rejects an open-appeal preview when the period has advanced', async () => {
    const {rpc} = setup(3);
    const quote = await queryCaseActions(p,input,rpc);
    await expect(queryCaseActions(p,{...input,action:'open-appeal',blockHash:quote.blockHash},rpc)).rejects.toMatchObject({code:'case-action-not-ready'});
  });
  it('simulates Agreement resolution only after a consistent ruling', async () => {
    const {rpc,calls} = setup(4,true);
    const quote = await queryCaseActions(p,input,rpc);
    expect(quote.actions).toEqual(['settle-rewards','resolve']);
    await queryCaseActions(p,{...input,action:'resolve',blockHash:quote.blockHash},rpc);
    expect(calls).toEqual([{to:expect.stringMatching(new RegExp(ONEHIVE.AGREEMENT,'i')),name:'resolve',args:[expect.any(BigInt)]}]);
  });
  it('accepts an earlier review block and rejects incoherent mappings, multiple rounds and reverted simulations', async () => {
    const {rpc} = setup();
    await expect(queryCaseActions(p,{...input,action:'open-appeal',blockHash:'0x00'},rpc)).resolves.toHaveProperty('tx');
    await expect(queryCaseActions(p,input,{...rpc,chain:async()=>100})).rejects.toMatchObject({code:'wrong-chain'});
    await expect(queryCaseActions({...p,jurySimulation:false},input,rpc)).rejects.toMatchObject({code:'case-action-not-ready'});
    await expect(queryCaseActions(p,input,setup(2,false,{badReverse:true}).rpc)).rejects.toMatchObject({code:'case-action-not-ready'});
    await expect(queryCaseActions(p,input,setup(2,false,{roundCount:2n}).rpc)).rejects.toMatchObject({code:'case-action-not-ready'});
    await expect(queryCaseActions(p,input,setup(2,false,{badSeatCount:true}).rpc)).rejects.toMatchObject({code:'case-action-not-ready'});
    await expect(queryCaseActions(p,input,setup(2,false,{badArbitrator:true}).rpc)).rejects.toMatchObject({code:'case-action-not-ready'});
    const failing = setup(2,false,{failSimulation:true}).rpc;
    const quote = await queryCaseActions(p,input,failing);
    await expect(queryCaseActions(p,{...input,action:'open-appeal' as CaseAction,blockHash:quote.blockHash},failing)).rejects.toMatchObject({code:'simulation'});
  });
});
