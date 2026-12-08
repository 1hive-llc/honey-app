import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveDependencies } from '../../src/web/queries.js';
import { parseProfile } from '../../src/web/profile.js';
const anchor = (number: string) => ({ number, hash: '0x' + 'ab'.repeat(32) });
const address='0x1111111111111111111111111111111111111111' as const;
afterEach(()=>vi.unstubAllGlobals());
describe('event log RPC',()=>{
 it('uses the separate endpoint and checks its chain',async()=>{
   const calls:{url:string;method:string}[]=[];
   vi.stubGlobal('fetch',async (url:string,init:RequestInit)=>{const q=JSON.parse(String(init.body));calls.push({url,method:q.method});return Response.json({jsonrpc:'2.0',id:q.id,result:q.method==='eth_chainId'?'0x64':q.method==='eth_getBlockByNumber'?anchor(q.params[0]):[]});});
   const p=parseProfile({GNOSIS_RPC_URL:'https://state.example',GNOSIS_LOGS_RPC_URL:'https://logs.example'});
   expect(await liveDependencies(p).decisionStart!(1n,10n,10n)).toBeNull();
   expect(calls.filter(x=>x.url.startsWith('https://logs.example')).map(x=>x.method)).toEqual(['eth_chainId','eth_getLogs']);
 });
 it('rejects a separate log source on the wrong chain',async()=>{
   vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{const q=JSON.parse(String(init.body));return Response.json({jsonrpc:'2.0',id:q.id,result:'0x1'});});
   const p=parseProfile({GNOSIS_RPC_URL:'https://state.example',GNOSIS_LOGS_RPC_URL:'https://logs.example'});
   await expect(liveDependencies(p).decisionStart!(1n,10n,10n)).rejects.toMatchObject({code:'wrong-chain'});
 });
 it('uses windows of at most ten blocks when the state source also serves logs',async()=>{
   const ranges:[bigint,bigint][]=[];
   vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{const q=JSON.parse(String(init.body));if(q.method==='eth_getBlockByNumber')return Response.json({jsonrpc:'2.0',id:q.id,result:anchor(q.params[0])});const f=q.params[0];ranges.push([BigInt(f.fromBlock),BigInt(f.toBlock)]);return Response.json({jsonrpc:'2.0',id:q.id,result:[]});});
   const p=parseProfile({GNOSIS_RPC_URL:'https://state.example'});
   expect(await liveDependencies(p).accountChallenges!(address,1n,21n)).toEqual([]);
   expect(ranges).toEqual([[1n,10n],[11n,20n],[21n,21n]]);
 });
});

describe('display RPC cache',()=>{
 it('caches token metadata without caching ordinary balance reads',async()=>{
   const requests:string[]=[];
   vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{const input=JSON.parse(String(init.body));const batch=Array.isArray(input),items=batch?input:[input];const result=items.map((q:any)=>{requests.push(q.params[0].data);return {jsonrpc:'2.0',id:q.id,result:q.params[0].data==='0x313ce567'?'0x'+(18).toString(16).padStart(64,'0'):'0x'+(7).toString(16).padStart(64,'0')};});return Response.json(batch?result:result[0]);});
   const p=parseProfile({GNOSIS_RPC_URL:'https://state.example'}), deps=liveDependencies(p,{cacheDisplayMetadata:true});
   const decimals={address,abi:[{type:'function',name:'decimals',stateMutability:'view',inputs:[],outputs:[{type:'uint8'}]}] as const,functionName:'decimals'} as const;
   const balance={address,abi:[{type:'function',name:'balanceOf',stateMutability:'view',inputs:[{type:'address'}],outputs:[{type:'uint256'}]}] as const,functionName:'balanceOf',args:[address] as unknown[]} as const;
   expect(await deps.client.readContract(decimals)).toBe(18);expect(await deps.client.readContract(decimals)).toBe(18);
   await deps.client.readContract(balance);await deps.client.readContract(balance);
   expect(requests.filter(x=>x==='0x313ce567')).toHaveLength(1);expect(requests.filter(x=>x.startsWith('0x70a08231'))).toHaveLength(2);
 });
});
