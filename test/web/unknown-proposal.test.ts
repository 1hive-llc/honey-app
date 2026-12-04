import { decodeFunctionData, encodeFunctionResult, zeroAddress } from 'viem';
import { expect, it } from 'vitest';
import { ONEHIVE } from '@1hive/honey-sdk/onehive/addresses';
import { convictionVotingAbi } from '@1hive/honey-sdk/abis/convictionVoting';
import { query } from '../../src/web/queries.js';
import { listen, webServer } from '../../src/web/server.js';
import { actor, fixture, profile } from './fixture.js';

it('reports an unknown proposal as not found in the app', async () => {
  const zero = [0n,false,zeroAddress,0n,0n,0n,0n,0,zeroAddress,0n] as const;
  const deps=fixture();
  const client={...deps.client,readContract:async <T>(request: Parameters<typeof deps.client.readContract>[0]):Promise<T> => request.functionName === 'getProposal' ? zero as T : request.functionName === 'ABSTAIN_PROPOSAL_ID' ? 1n as T : deps.client.readContract<T>(request)};
  const app=webServer(profile,q=>query(profile,q,{...deps,client}),'fixture');
  try {
    const base=await listen(app,0);
    const abstain=await fetch(`${base}/api/proposals/1`,{headers:{'x-honey-read':'1'}});
    expect(abstain.status).toBe(200);
    expect((await abstain.json()).data.reservedAbstain).toBe(true);
    const accepting = {...client, simulateContract:async () => ({status:'success' as const,gasEstimate:123n})};
    for (const direction of [undefined, 'withdraw'] as const) {
      const preview = await query({...profile,jurySimulation:true,env:{...profile.env,ONEHIVE_CONVICTION_VOTING:ONEHIVE.CONVICTION_VOTING}}, {op:'conviction-preview',input:{id:'1',account:actor,amount:'1',...(direction ? {direction} : {})}}, {...deps,client:accepting});
      if (!('tx' in preview)) throw Error('Expected a transaction preview.');
      expect(preview.tx.to.toLowerCase()).toBe(ONEHIVE.CONVICTION_VOTING.toLowerCase());
      expect(decodeFunctionData({abi:convictionVotingAbi,data:preview.tx.data}).functionName).toBe(direction ? 'withdrawFromProposal' : 'stakeToProposal');
    }
    await expect(query({...profile,jurySimulation:true,env:{...profile.env,ONEHIVE_CONVICTION_VOTING:ONEHIVE.CONVICTION_VOTING}}, {op:'conviction-execute-preview',input:{id:'1',account:actor}}, {...deps,client})).rejects.toMatchObject({code:'execution-not-ready'});
    const web=await fetch(`${base}/api/proposals/999999`,{headers:{'x-honey-read':'1'}});
    expect(web.status).toBe(404);
    expect((await web.json()).error.message).toContain('not found');
  } finally { await new Promise<void>(resolve=>app.close(()=>resolve())); }
}, 20000);

it('identifies the reserved abstention slot even when its tuple has been populated', async () => {
  const { readConvictionProposal, buildProposalTokenPreview, buildProposalActionPreview } = await import('@1hive/honey-sdk/onehive/tools/governance');
  const base = fixture().client;
  const client = {...base, readContract:async <T>(request:Parameters<typeof base.readContract>[0]):Promise<T> => {
    if (request.functionName === 'ABSTAIN_PROPOSAL_ID') return 42n as T;
    if (request.functionName === 'getProposal') return [0n,false,zeroAddress,1n,0n,0n,0n,0,zeroAddress,0n] as T;
    return base.readContract<T>(request);
  }};
  expect((await readConvictionProposal({proposalId:'42',chainId:31337},client)).reservedAbstain).toBe(true);
  await expect(query({...profile,jurySimulation:true}, {op:'conviction-preview',input:{id:'42',account:actor,amount:'1'}}, {...fixture(),client})).rejects.toMatchObject({code:'simulation'});
  expect((await buildProposalTokenPreview({proposalId:'42',chainId:31337,from:actor,amountHny:'1'},'stake',{client})).ok).toBe(false);
  expect((await buildProposalActionPreview({proposalId:'42',chainId:31337,from:actor},'execute',{client})).ok).toBe(false);
});

it('reads the creation event when the funding getter rejects an over-limit amount', async () => {
  const deps = fixture();
  const client = {...deps.client, readContract:async <T>(request:Parameters<typeof deps.client.readContract>[0]):Promise<T> => {
    if (request.functionName === 'getProposal') throw Error('CV_AMOUNT_OVER_MAX_RATIO');
    return deps.client.readContract<T>(request);
  }};
  const event = {title:'Community garden',link:'https://example.org/garden',submitter:actor,beneficiary:actor,amount:10n,stable:false,actionId:3n} as const;
  const detail = await query(profile,{op:'detail',kind:'proposals',id:'7'},{...deps,client,proposalMetadata:async()=>event});
  expect(detail).toMatchObject({creationOnly:true,metadata:{link:event.link},data:{requestedAmount:'10',beneficiary:actor}});
  expect(detail).not.toHaveProperty('data.status');
  await expect(query(profile,{op:'detail',kind:'proposals',id:'7'},{...deps,client,proposalMetadata:async()=>null})).rejects.toThrow('CV_AMOUNT_OVER_MAX_RATIO');
});
