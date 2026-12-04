import { describe, expect, it } from 'vitest';
import { keccak256, stringToHex } from 'viem';
import type { ChainClient, ContractReadRequest } from '@1hive/honey-sdk/onehive/clients/chain';
import { decisionEnd, query } from '../../src/web/queries.js';
import { actor, profile } from './fixture.js';

const script = '0x00000001' as const;
function setup({status = 0, open = true, yes = 60n, no = 20n, snapshot = 0, extension = 0n, timestamp = 110n} = {}) {
  const client: ChainClient = {chainId:31337,rpcUrl:profile.rpcUrl,getChainId:async()=>31337,getBlockNumber:async()=>10n,getBytecode:async()=> '0x01',estimateGas:async()=>1n,simulateContract:async()=>({status:'success'}),
    async readContract<T>(req: ContractReadRequest) {
      expect(req.blockNumber).toBe(10n);
      const values: Record<string,unknown> = {votesLength:1n,getVote:[yes,no,100n,100n,5n,status,0n,0n,0n,0n,extension,snapshot,keccak256(script)],getSetting:[10n,500000000000000000n,100000000000000000n,0n,2n,5n,0n],canExecute:!open,isVoteOpenForVoting:open,canVote:true,getCastVote:[0,actor],token:actor,symbol:'HNY',decimals:18,balanceOfAt:42n,balanceOf:99n};
      if (!(req.functionName in values)) throw Error('unexpected');
      return values[req.functionName] as T;
    }};
  const deps = {client,index:async()=>{throw Error('unexpected')},juryClock:async()=>timestamp,decisionStart:async(id:bigint,block:bigint)=> {expect([id,block]).toEqual([0n,6n]);return {creator:actor as `0x${string}`,context:stringToHex('https://example.org/discussion'),executionScript:script};}};
  return deps;
}
describe('Decision reads', () => {
  it('reads on-chain list and account snapshot at one block', async () => {
    const result = await query(profile,{op:'decisions',page:1,account:actor},setup());
    expect(result).toMatchObject({total:'1',hasNext:false,block:'10',currentBalance:'99',rows:[{id:'0',status:'Open',power:'42',context:'https://example.org/discussion',executionScript:script,data:{voter:{canVote:true,state:'Absent'}}}]});
  });
  it('uses the voting contract token when it differs from the configured Honey token', async () => {
    const deps = setup();
    const read = deps.client.readContract.bind(deps.client);
    deps.client.readContract = async <T>(req: ContractReadRequest) => {
      if (req.functionName === 'votesLength') return 0n as T;
      if (req.functionName === 'symbol') return (req.address === actor ? 'VOTE' : 'HNY') as T;
      return read<T>(req);
    };
    const result = await query({...profile, verifiedTestDao:true}, {op:'decisions',page:1}, deps);
    expect(result).toMatchObject({rows:[],token:{address:actor,symbol:'VOTE',decimals:18}});
  });
  it.each([[0,false,60n,20n,'Passed'],[0,false,20n,60n,'Rejected'],[1,false,60n,20n,'Paused'],[2,false,60n,20n,'Cancelled'],[3,false,60n,20n,'Enacted']] as const)('classifies status %i', async (status,open,yes,no,expected) => {
    expect(await query(profile,{op:'decision',id:'0'},setup({status,open,yes,no}))).toMatchObject({status:expected});
  });
  it('does not predict a close time while a vote is paused', async () => {
    expect(await query(profile,{op:'decision',id:'0'},setup({status:1,open:false}))).toMatchObject({status:'Paused',closeAfter:null});
  });
  it('includes a quiet-ending flip not yet cached on-chain', async () => {
    const result = await query(profile,{op:'decision',id:'0'},setup({snapshot:2,timestamp:110n}));
    expect(result).toMatchObject({closeAfter:'115'});
    expect(decisionEnd((result as any).data,109n)).toBe('110');
  });
  it('uses the execution event time for an enacted decision', async () => {
    const deps = setup({status:3,open:false});
    const result = await query(profile,{op:'decision',id:'0'},{...deps,decisionExecuted:async(id,from,to)=> { expect([id,from,to]).toEqual([0n,6n,10n]); return 123n; }});
    expect(result).toMatchObject({status:'Enacted',enactedAt:'123'});
  });
  it('withholds an event script and context when its hash does not match', async () => {
    const deps = setup();
    const result = await query(profile,{op:'decision',id:'0'},{...deps,decisionStart:async()=>({creator:actor as `0x${string}`,context:stringToHex('https://example.org/discussion'),executionScript:'0x1234' as const})});
    expect(result).toMatchObject({executionScript:null,context:null,creator:null});
  });
  it('refuses an unknown id', async () => {
    await expect(query(profile,{op:'decision',id:'1'},setup())).rejects.toMatchObject({code:'decision-not-found'});
  });
});
