import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { zeroAddress, getAddress } from 'viem';
import { syntheticDeployment, syntheticAddresses } from './approved-fixture.js';
import { listen, webServer } from '../../src/web/server.js';
import { actor, profile } from './fixture.js';

it('explains the wallet shortfall after counting available collateral for a signaling proposal', async () => {
  const token = syntheticAddresses.honey;
  const values: Record<string, unknown> = {
    CREATE_PROPOSALS_ROLE: '0x' + 'aa'.repeat(32), getSigner:[1n,false], getCurrentSettingId:1n,
    hasPermission:true, stakingFactory:syntheticAddresses.factory, getInstance:syntheticAddresses.pool, token,
    unlockedBalanceOf:2n, getLock:[0n,0n], balanceOf:3n, allowance:0n,
    getDisputableInfo:[true,1n], getCollateralRequirement:[token,0n,10n,0n], symbol:'DEMO', decimals:0
  };
  const client = {getBlock:async () => ({number:42n,hash:'0x'+'aa'.repeat(32)}),
    readContract:async ({functionName}:{functionName:string}) => {
      if (!(functionName in values)) throw Error('Unexpected read');
      return values[functionName];
    }} as unknown as import('viem').PublicClient;
  const rpcUrl = 'http://127.0.0.1:18545';
  vi.stubEnv('GNOSIS_RPC_URL', rpcUrl);
  const dir = await mkdtemp(join(scratchRoot(),'honey-collateral-'));
  const run = async () => ({});
  const server = webServer(profile, run, 'profile', 20000, syntheticDeployment(rpcUrl, run, client), { dataDir: dir });
  try {
    const base = await listen(server,0);
    const response = await fetch(base+'/api/preview/proposal-create',{method:'POST',headers:{origin:base,'content-type':'application/json','x-honey-read':'1','x-honey-network':'deployment'},body:JSON.stringify({from:actor,title:'Signal',link:'https://example.org',amount:'0',stable:false,beneficiary:zeroAddress})});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({step:'refused',message:'Add 5 DEMO to this wallet to cover the Agreement collateral.'});
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllEnvs();
    await rm(dir,{recursive:true,force:true});
  }
});
