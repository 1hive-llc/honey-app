import { describe, expect, it } from 'vitest';
import { decodeFunctionData } from 'viem';
import { convictionVotingAbi } from '@1hive/honey-sdk/abis/convictionVoting';
import { query } from '../../src/web/queries.js';
import { actor, fixture, profile } from './fixture.js';

describe('Conviction support steps', () => {
  it('allocates support directly without reading a token allowance', async () => {
    const reads:string[] = [];
    const deps = fixture();
    const original = deps.client;
    const client = { ...original,
      async readContract<T>(req: Parameters<typeof original.readContract>[0]): Promise<T> {
        reads.push(req.functionName);
        return original.readContract<T>(req);
      },
      getBytecode: async () => '0x01' as const,
      simulateContract: async () => ({ status: 'success' as const })
    };
    const result = await query(profile, {op:'conviction-preview',input:{id:'20',account:actor,amount:'1'}}, {...deps,client});
    if (!('tx' in result) || !result.tx) throw Error('missing transaction');
    expect(result).toMatchObject({support:{accountBeforeRaw:'7000000000000000000',accountAfterRaw:'8000000000000000000',totalBeforeRaw:'25000000000000000000',totalAfterRaw:'26000000000000000000'},step:'stake',tx:{from:actor,chainId:31337,value:'0'}});
    expect(reads).not.toContain('allowance');
    const decoded = decodeFunctionData({abi:convictionVotingAbi,data:result.tx.data});
    expect(decoded.functionName).toBe('stakeToProposal');
    expect(decoded.args).toEqual([20n,10n ** 18n]);
  });
  it('explains a support amount larger than the wallet balance', async () => {
    const deps = fixture(), original = deps.client;
    const client = {...original,
      async readContract<T>(req:Parameters<typeof original.readContract>[0]):Promise<T> {
        return req.functionName === 'balanceOf' ? 0n as T : original.readContract<T>(req);
      },
      getBytecode:async () => '0x01' as const,
      simulateContract:async () => ({status:'revert' as const,reason:'Insufficient balance'})
    };
    await expect(query(profile,{op:'conviction-preview',input:{id:'20',account:actor,amount:'1'}},{...deps,client})).rejects.toMatchObject({code:'support-balance'});
  });
  it('previews a withdrawal without requesting an allowance', async () => {
    const deps = fixture();
    const client = {...deps.client, getBytecode:async () => '0x01' as const, simulateContract:async () => ({status:'success' as const})};
    const result = await query(profile, {op:'conviction-preview',input:{id:'20',account:actor,amount:'1',direction:'withdraw'}}, {...deps,client});
    if (!('tx' in result) || !result.tx) throw Error('missing transaction');
    expect(result).toMatchObject({step:'withdraw',support:{accountBeforeRaw:'7000000000000000000',accountAfterRaw:'6000000000000000000',totalAfterRaw:'24000000000000000000'}});
    expect(decodeFunctionData({abi:convictionVotingAbi,data:result.tx.data}).functionName).toBe('withdrawFromProposal');
  });

});
