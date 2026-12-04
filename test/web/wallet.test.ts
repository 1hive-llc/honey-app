import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error browser module
import { guardBinding, walletBatchMode, trackWalletBatch, signPreview, connect, switchNetwork, REFUSAL, DEPLOYMENT_REFUSAL } from '../../src/web/app/wallet.js';
const tx = { chainId: 31337, from: '0x1111111111111111111111111111111111111111', to: '0x2222222222222222222222222222222222222222', data: '0x12345678', value: '17' };
const checkpoint = { blockNumber: 10, blockHash: '0x' + 'ab'.repeat(32) };
const binding = { allowed: true, chainId: 31337, checkpoint: checkpoint };
describe('browser wallet boundary', () => {
  it('refuses nonlocal binding before calling the wallet', async () => {
    let calls = 0;
    const provider = { request: async () => { calls++; } };
    await expect(signPreview(provider, { allowed: false, chainId: 100 }, tx)).rejects.toThrow(REFUSAL);
    expect(calls).toBe(0);
    expect(() => guardBinding(binding, { ...tx, chainId: 100 })).toThrow(REFUSAL);
  });
  it('refuses a stale preview before sending', async () => {
    const calls: string[] = [];
    const provider = { request: async ({method}: any) => { calls.push(method); return method === 'eth_accounts' ? [tx.from] : '0x7a69'; } };
    await expect(signPreview(provider, binding, tx, {isCurrent:()=>false, revalidate:async()=>{}})).rejects.toThrow('wallet or network changed');
    expect(calls).toEqual(['eth_accounts','eth_chainId']);
  });
  it('refuses when the wallet changes during the checkpoint lookup', async () => {
    let current = true;
    const calls: string[] = [];
    const provider = { request: async ({method}: any) => { calls.push(method); if (method === 'eth_accounts') return [tx.from]; if (method === 'eth_chainId') return '0x7a69'; if (method === 'eth_getBlockByNumber') { current = false; return {hash: checkpoint.blockHash}; } } };
    await expect(signPreview(provider, binding, tx, {isCurrent: () => current, revalidate:async()=>{}})).rejects.toThrow('Your wallet or network changed. Review the action again.');
    expect(calls).not.toContain('eth_sendTransaction');
  });
  it('refuses a wrong wallet chain before sending', async () => {
    const calls: string[] = [];
    const provider = { request: async ({method}: any) => { calls.push(method); return method === 'eth_accounts' ? [tx.from] : '0x64'; } };
    await expect(signPreview(provider, binding, tx, {revalidate:async()=>{}})).rejects.toThrow('Switch your wallet to the configured network.');
    expect(calls).toEqual(['eth_accounts','eth_chainId']);
  });
  it('refuses a different deployment before an account prompt or transaction', async () => {
    const calls: string[] = [];
    const provider = { request: async ({method}: any) => { calls.push(method); if (method === 'eth_chainId') return '0x7a69'; if (method === 'eth_accounts') return [tx.from]; if (method === 'eth_getBlockByNumber') return {hash:'0x' + 'cd'.repeat(32)}; } };
    await expect(connect(provider, binding)).rejects.toThrow(DEPLOYMENT_REFUSAL);
    expect(calls).toEqual(['eth_chainId', 'eth_getBlockByNumber']);
    calls.length = 0;
    await expect(signPreview(provider, binding, tx, {revalidate:async()=>{}})).rejects.toThrow(DEPLOYMENT_REFUSAL);
    expect(calls).not.toContain('eth_sendTransaction');
  });
  it('reports user rejection and reverted receipts', async () => {
    const request = async ({method}: any) => { if (method === 'eth_accounts') return [tx.from]; if (method === 'eth_chainId') return '0x7a69'; if (method === 'eth_getBlockByNumber') return {hash:checkpoint.blockHash}; if (method === 'eth_sendTransaction') throw {code:4001}; };
    await expect(signPreview({request}, binding, tx, {revalidate:async()=>{}})).rejects.toThrow('Wallet request rejected');
    const reverted = async ({method}: any) => { if (method === 'eth_accounts') return [tx.from]; if (method === 'eth_chainId') return '0x7a69'; if (method === 'eth_getBlockByNumber') return {hash:checkpoint.blockHash}; if (method === 'eth_sendTransaction') return '0xabc'; if (method === 'eth_getTransactionReceipt') return {status:'0x0',blockNumber:'0x2'}; if (method === 'eth_call') throw Error('execution reverted: denied'); };
    await expect(signPreview({request:reverted}, binding, tx, {revalidate:async()=>{}})).rejects.toThrow('This transaction failed.');
  });
  it('keeps tracking after a temporary pending receipt lookup failure', async () => {
    let reads = 0; const states: string[] = [];
    const request = async ({method}: any) => {
      if (method === 'eth_accounts') return [tx.from];
      if (method === 'eth_chainId') return '0x7a69';
      if (method === 'eth_getBlockByNumber') return {hash:checkpoint.blockHash};
      if (method === 'eth_sendTransaction') return '0xabc';
      if (method === 'eth_getTransactionReceipt') { if (reads++ === 0) throw Error('archive temporarily unavailable'); return {status:'0x1',blockNumber:'0x2'}; }
    };
    await signPreview({request}, binding, tx, {interval:1, revalidate:async()=>{}, status:(event: any)=>states.push(event.state)});
    expect(states).toEqual(['pending', 'confirmed']);
    expect(reads).toBe(2);
  });
  it('refuses to send when a fresh policy check was not supplied', async () => {
    const calls: string[] = [];
    const provider = { request: async ({method}: any) => { calls.push(method); if (method === 'eth_accounts') return [tx.from]; if (method === 'eth_chainId') return '0x7a69'; if (method === 'eth_getBlockByNumber') return {hash:checkpoint.blockHash}; } };
    await expect(signPreview(provider, binding, tx)).rejects.toThrow('fresh transaction policy check');
    expect(calls).not.toContain('eth_sendTransaction');
  });
  it('sends the transaction that was previewed', async () => {
    let sent: any;
    const provider = { request: async ({ method, params }: any) => {
      if (method === 'eth_accounts') return [tx.from];
      if (method === 'eth_chainId') return '0x7a69';
      if (method === 'eth_getBlockByNumber') return {hash:checkpoint.blockHash}; if (method === 'eth_sendTransaction') { sent = params[0]; return '0xabc'; }
      if (method === 'eth_getTransactionReceipt') return { status: '0x1', blockNumber: '0x2' };
    } };
    await signPreview(provider, binding, tx, {revalidate:async()=>{}});
    expect(sent).toEqual({ from: tx.from, to: tx.to, data: tx.data, value: '0x11', chainId: '0x7a69' });
  });
});


it('distinguishes allowance operation mode from source mode', async () => {
  // @ts-expect-error Browser module is plain JavaScript.
  const { validResponseSource } = await import('../../src/web/app/wallet.js');
  expect(validResponseSource('preview/stake-allowance', 'deployment', { mode:'increase', chainId:31337 })).toBe(true);
  expect(validResponseSource('preview/stake-allowance', 'deployment', { mode:'fixture', chainId:31337 })).toBe(false);
  expect(validResponseSource('stake', 'deployment', { mode:'fixture', chainId:31337 })).toBe(false);
  expect(validResponseSource('stake', 'deployment', { mode:'profile', chainId:1 })).toBe(false);
});

 it('refuses a completed appeal preview after its period changes before Sign', async () => {
  // @ts-expect-error Browser module is plain JavaScript.
  const {validateAppealPreview} = await import('../../src/web/app/case-signing.js');
  const preview={id:'21',coreId:'3',localId:'7',action:'open-appeal'};
  let quote={...preview,actions:['open-appeal'], block:'2',blockHash:checkpoint.blockHash};
  await validateAppealPreview(async()=>quote,preview,{request:async()=>({hash:checkpoint.blockHash})});
  quote={...quote,actions:['close-appeal']};
  const calls:string[]=[];
  const provider={request:async({method}:any)=>{calls.push(method); if(method==='eth_accounts') return [tx.from]; if(method==='eth_chainId') return '0x7a69'; if(method==='eth_getBlockByNumber') return {hash:checkpoint.blockHash}; }};
  await expect(signPreview(provider,binding,tx,{revalidate:()=>validateAppealPreview(async()=>quote,preview,provider)})).rejects.toThrow('The case changed.');
  expect(calls).not.toContain('eth_sendTransaction');
});

it('reads the case at the wallet tip and refuses when the app lacks it', async () => {
  // @ts-expect-error Browser module is plain JavaScript.
  const {validateAppealPreview} = await import('../../src/web/app/case-signing.js');
  const tip = '0x' + 'bb'.repeat(32), preview = {id:'21',coreId:'3',localId:'7',action:'open-appeal'};
  let requested = '';
  const provider = {request:async ({params}:any) => {expect(params[0]).toBe('latest'); return {hash:tip};}};
  await expect(validateAppealPreview(async (hash:string) => {requested=hash; throw Error('app RPC lacks block');},preview,provider)).rejects.toThrow('app RPC lacks block');
  expect(requested).toBe(tip);
});

it('lets the wallet manage network configuration', async () => {
  const request = vi.fn(async () => { throw {code:4902}; });
  await expect(switchNetwork({request}, binding)).rejects.toEqual({code:4902});
  expect(request).toHaveBeenCalledExactlyOnceWith({method:'wallet_switchEthereumChain', params:[{chainId:'0x7a69'}]});
});

it('requires a checkpoint and rechecks before a human wallet request', async () => {
  const deployed = {allowed:true, deployment:'production', chainId:100, checkpoint:checkpoint};
  const calls:string[] = [];
  const provider = {request:async ({method}:any) => {
    calls.push(method);
    if (method === 'eth_accounts') return [tx.from];
    if (method === 'eth_chainId') return '0x64';
    if (method === 'eth_getBlockByNumber') return {hash:checkpoint.blockHash};
    if (method === 'eth_sendTransaction') return '0xabc';
    if (method === 'eth_getTransactionReceipt') return {status:'0x1',blockNumber:'0x7b'};
  }};
  await expect(signPreview(provider, {...deployed, checkpoint:undefined}, {...tx, chainId:100}, {revalidate:async()=>{}})).rejects.toThrow(REFUSAL);
  expect(calls).toEqual([]);
  await signPreview(provider, deployed, {...tx, chainId:100}, {revalidate:async()=>{calls.push('revalidate');}});
  expect(calls).toEqual(['eth_accounts','eth_chainId','eth_chainId','eth_getBlockByNumber','revalidate','eth_chainId','eth_sendTransaction','eth_getTransactionReceipt']);
});

it('requests the bound Gnosis chain without adding a network', async () => {
  const calls: unknown[] = [];
  await switchNetwork({request: async (args: unknown) => { calls.push(args); }}, { ...binding, chainId: 100, deployment: 'production' });
  expect(calls).toEqual([{method:'wallet_switchEthereumChain', params:[{chainId:'0x64'}]}]);
});

it('uses only capabilities for the connected account on chain 100', async () => {
  const provider = {request:async ({method,params}:any) => {
    expect(method).toBe('wallet_getCapabilities');
    expect(params).toEqual([tx.from,['0x64']]);
    return {'0x64':{atomic:{status:'supported'}}};
  }};
  expect(await walletBatchMode(provider,tx.from,100)).toBe('atomic');
  expect(await walletBatchMode(provider,tx.from,31337)).toBe(false);
  expect(await walletBatchMode({request:async()=>({'0x1':{}})},tx.from,100)).toBe(false);
  expect(await walletBatchMode({request:async()=>({'0x64':{}})},tx.from,100)).toBe('sequential');
  expect(await walletBatchMode({request:async()=>{throw Error('Unsupported');}},tx.from,100)).toBe(false);
});

it('checks batch chain, identity, terminal status and each wallet receipt', async () => {
  const receipts = [{status:'0x1',transactionHash:'0x'+'a1'.repeat(32)}];
  const result = {id:'bundle',chainId:'0x64',status:200,atomic:true,receipts};
  const provider = (changes:object) => ({request:async()=>({...result,...changes})});
  expect(await trackWalletBatch(provider({}),'bundle')).toEqual(receipts);
  await expect(trackWalletBatch(provider({chainId:'0x1'}),'bundle')).rejects.toThrow('different');
  await expect(trackWalletBatch(provider({status:600}),'bundle')).rejects.toMatchObject({finished:true,batchStatus:600});
  await expect(trackWalletBatch(provider({receipts:[]}),'bundle')).rejects.toMatchObject({finished:false,batchStatus:200});
  await expect(trackWalletBatch(provider({receipts:[{...receipts[0],status:'0x0'}]}),'bundle')).rejects.toMatchObject({finished:true,batchStatus:200});
});
