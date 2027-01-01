import { decodeFunctionData, encodeFunctionResult, keccak256, parseAbi, toHex, type Address, type Hex } from 'viem';
import { expect, it, vi } from 'vitest';
import { identityFlow, type IdentityAction } from '@1hive/honey-sdk/web/identity-flow';
import { parseProfile } from '../../src/web/profile.js';
import type { StakeDeps } from '@1hive/honey-sdk/web/stake';

const [account, registry, ledger, token] = [1, 2, 3, 4].map(n => `0x${String(n).repeat(40)}` as Address) as [Address, Address, Address, Address];
const hash = `0x${'ab'.repeat(32)}` as Hex;
const evidence = `0x${'cd'.repeat(32)}` as Hex;
const p = parseProfile({HONEY_WEB_CHAIN_ID:'31337', FORK_RPC_URL:'http://127.0.0.1:8545', HONEY_WEB_IDENTITY_REGISTRY:registry, ONEHIVE_HONEY_TOKEN:token});
const bondContext = keccak256(toHex('honey-v2.stake-context.identity-bond'));
const abi = parseAbi([
  'function contextManager(bytes32) view returns (address)',
  'function managerAllowance(address,bytes32,address) view returns (uint256)',
  'function approveManager(bytes32,address,uint256)',
  'function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function stakeRegistry() view returns (address)', 'function latestApplicationOf(address) view returns (uint256)', 'function isVerified(address) view returns (bool)', 'function applications(uint256) view returns (address,address,bytes32,uint64,uint64,uint8,address,address,uint64,bytes32,bytes32,uint256)', 'function getRuling(uint256) view returns (bool,uint256)', 'function disputes(uint256) view returns (uint256,bool,uint256,uint64)', 'function arbitrator() view returns (address)', 'function activeMemberChallengeOf(address) view returns (uint256)', 'function memberChallenges(uint256) view returns (address,address,address,bytes32,bytes32,uint64,uint64,uint8,uint256)', 'function feeToken() view returns (address)', 'function arbitrationCost() view returns (uint256)', 'function applicationBond() view returns (uint256)', 'function challengeBond() view returns (uint256)', 'function responseBond() view returns (uint256)', 'function challengeDuration() view returns (uint64)', 'function responseDuration() view returns (uint64)', 'function stakeToken() view returns (address)', 'function withdrawableBalanceOf(address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function applyForVerification(bytes32)', 'function finalizeApplication(uint256)', 'function challengeApplication(uint256,bytes32)', 'function defendApplication(uint256,bytes32)', 'function challengeMember(address,bytes32)', 'function defendMember(uint256,bytes32)', 'function claimApplicationDefault(uint256)', 'function claimMemberChallengeDefault(uint256)', 'function resolveApplication(uint256)', 'function resolveMemberChallenge(uint256)', 'function deposit(uint256)', 'function approve(address,uint256) returns (bool)', 'function transfer(address,uint256) returns (bool)']);
function mock(feeBalance = 100n, overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = { symbol:'DEMOHNY', decimals:18, stakeRegistry:ledger, contextManager:registry, managerAllowance:10n, arbitrator:registry, activeMemberChallengeOf:0n, latestApplicationOf:0n, isVerified:false, feeToken:p.honey, arbitrationCost:8n, stakeToken:p.honey, applicationBond:10n, challengeBond:20n, responseBond:30n, challengeDuration:40, responseDuration:50, withdrawableBalanceOf:2n, balanceOf:100n, allowance:3n, ...overrides };
  const call = vi.fn<StakeDeps['call']>(async ({from,data}, block) => {
    expect(block).toBe(hash);
    if (from) return '0x';
    const decoded = decodeFunctionData({abi,data});
    const value = decoded.functionName === 'balanceOf' && decoded.args?.[0] === registry ? feeBalance : values[decoded.functionName];
    return encodeFunctionResult({abi,functionName:decoded.functionName,result:value} as never);
  });
  return {chain:async()=>31337,block:async()=>({hash,number:1n,timestamp:100n}),call};
}
it('quotes chain parameters and simulates exactly the returned call for each action', async () => {
  const rpc = mock();
  const quote = await identityFlow(p, {account}, rpc);
  expect(quote).toMatchObject({token:{symbol:'DEMOHNY',decimals:18},applicationBond:'10',challengeBond:'20',responseBond:'30',challengeDuration:'40',responseDuration:'50',available:'2'});
  for (const action of ['approve','deposit','apply','finalize','challenge-application','defend-application','challenge-member','defend-member','resolve-application','resolve-member','default-application','default-member'] as IdentityAction[]) {
    const result = await identityFlow(p, {account,action,blockHash:hash,id:'1',member:account,evidenceHash:evidence,amount:'10'}, rpc);
    expect('tx' in result && result.tx).toMatchObject({from:account,chainId:31337,value:'0'});
    if ('tx' in result) expect(rpc.call.mock.calls.at(-1)?.[0]).toEqual({from:account,to:result.tx.to,data:result.tx.data});
  }
});
it('requires permission for the whole verification deposit before applying', async () => {
  const rpc = mock(100n, {withdrawableBalanceOf:10n, managerAllowance:3n});
  const input = {account, blockHash:hash};
  await expect(identityFlow(p, {account}, rpc)).resolves.toMatchObject({managerAllowance:'3', managerPermissionNeeded:true});
  await expect(identityFlow(p, {...input, action:'apply', evidenceHash:evidence}, rpc)).rejects.toMatchObject({code:'identity-not-ready'});
  await expect(identityFlow(p, {...input, action:'approve-manager', amount:'7'}, rpc)).rejects.toMatchObject({code:'identity-not-ready'});
  expect(rpc.call.mock.calls.some(([call]) => call.from)).toBe(false);
  const result = await identityFlow(p, {...input, action:'approve-manager', amount:'10'}, rpc);
  if (!('tx' in result)) throw Error('missing permission preview');
  const {tx} = result;
  expect(tx).toMatchObject({from:account, to:ledger, value:'0'});
  expect(decodeFunctionData({abi,data:tx.data})).toMatchObject({functionName:'approveManager', args:[bondContext,registry,10n]});
  expect(rpc.call.mock.calls.at(-1)?.[0]).toEqual({from:account,to:ledger,data:tx.data});
});

it('refuses redundant permission and an unrecognised verification manager', async () => {
  const grant = {account, action:'approve-manager' as const, blockHash:hash, amount:'10'};
  await expect(identityFlow(p, grant, mock())).rejects.toMatchObject({code:'identity-not-ready'});
  const rpc = mock(100n, {contextManager:token, managerAllowance:0n});
  await expect(identityFlow(p, {account}, rpc)).resolves.toMatchObject({managerPermissionNeeded:null});
  await expect(identityFlow(p, grant, rpc)).rejects.toMatchObject({code:'identity-not-ready'});
  await expect(identityFlow(p, {account, action:'apply', evidenceHash:evidence, blockHash:hash}, rpc)).rejects.toMatchObject({code:'identity-not-ready'});
  expect(rpc.call.mock.calls.some(([call]) => call.from)).toBe(false);
});

it('accepts an earlier review block and refuses a reverted identity action', async () => {
  const rpc = mock();
  await expect(identityFlow(p,{account,action:'apply',evidenceHash:evidence,blockHash:`0x${'ef'.repeat(32)}`},rpc)).resolves.toHaveProperty('tx');
  rpc.call.mockClear();
  expect(rpc.call).not.toHaveBeenCalled();
  const original = rpc.call.getMockImplementation()!;
  rpc.call.mockImplementation(async (call, hash) => { if (call.from) throw Error('revert'); return original(call, hash); });
  await expect(identityFlow(p,{account,action:'apply',evidenceHash:evidence,blockHash:hash},rpc)).rejects.toMatchObject({code:'identity-not-ready'});
});

it('refuses fee funding other than the exact shortfall', async () => {
  const rpc = mock();
  await expect(identityFlow(p, {account,action:'fund-fee',blockHash:hash,amount:'10'}, rpc)).rejects.toMatchObject({code:'identity-not-ready'});
});

it('simulates a transfer for exactly the current shared fee shortfall', async () => {
  const rpc = mock(5n);
  const result = await identityFlow(p, {account,action:'fund-fee',blockHash:hash,amount:'3'}, rpc);
  expect(result).toMatchObject({feeCost:'8',feeBalance:'5'});
  if (!('tx' in result)) throw Error('missing preview');
  expect(decodeFunctionData({abi,data:result.tx.data})).toMatchObject({functionName:'transfer',args:[registry,3n]});
  await expect(identityFlow(p, {account,action:'fund-fee',blockHash:hash,amount:'4'}, rpc)).rejects.toMatchObject({code:'identity-not-ready'});
});

it('reads application and membership deadlines and ruling readiness at the pinned block', async () => {
  const rpc = mock(100n, {latestApplicationOf:7n, isVerified:true, activeMemberChallengeOf:8n,
    applications:[account,account,evidence,1n,200n,2,ledger,account,150n,evidence,evidence,3n],
    memberChallenges:[account,ledger,account,evidence,evidence,2n,160n,2,4n],
    disputes:[19n,true,1n,99n], getRuling:[true,1n]});
  const quote = await identityFlow(p,{account},rpc);
  expect(quote).toMatchObject({verified:true,application:{id:'7',status:2,responseDeadline:'150',challenger:ledger,defender:account,rulingReady:true},
    memberChallenge:{id:'8',status:2,responseDeadline:'160',challenger:ledger,defender:account,rulingReady:true,disputeId:'19'}});
});

it('does not mark a refusal to rule as resolvable by the registry', async () => {
  const rpc = mock(100n, {activeMemberChallengeOf:8n, memberChallenges:[account,ledger,account,evidence,evidence,2n,160n,2,4n],
    disputes:[19n,true,0n,99n], getRuling:[true,0n]});
  expect(await identityFlow(p,{account},rpc)).toMatchObject({memberChallenge:{rulingReady:false}});
});

it('exposes v0.3.0 single-tx capabilities from honey-sdk v0.6.0 and keeps v0.2.0 fallback', async () => {
  const v2 = await identityFlow(p, { account }, mock());
  expect(v2).toMatchObject({ singleTxApplySupported: false, approveAndCallSupported: false, registryAllowance: null });

  const v3Abi = parseAbi([
    ...abi.map(item => `${item.type} ${item.name}(${(item.inputs || []).map(i => i.type).join(',')})${item.stateMutability === 'view' ? ' view' : ''}${item.outputs?.length ? ` returns (${item.outputs.map(o => o.type).join(',')})` : ''}`),
    'function receiveApproval(address,uint256,address,bytes)',
    'function depositAndAllocate(address,bytes32,bytes32,uint256)',
    'function approveAndCall(address,uint256,bytes) returns (bool)'
  ]);
  const call = vi.fn<StakeDeps['call']>(async ({ from, data }) => {
    const decoded = decodeFunctionData({ abi: v3Abi, data });
    if (!from && decoded.functionName === 'receiveApproval') throw { data: '0xc1ab6dc1' };
    if (!from && decoded.functionName === 'depositAndAllocate') throw { data: '0xc0fc8a8a' };
    if (!from && decoded.functionName === 'approveAndCall') throw { data: '0x2c5211c6' };
    if (from && decoded.functionName === 'approveAndCall') return encodeFunctionResult({ abi: v3Abi, functionName: 'approveAndCall', result: true } as never);
    if (decoded.functionName === 'allowance') return encodeFunctionResult({ abi: v3Abi, functionName: 'allowance', result: 0n } as never);
    const values: Record<string, unknown> = { symbol:'DEMOHNY', decimals:18, stakeRegistry:ledger, contextManager:registry, managerAllowance:0n, arbitrator:registry, activeMemberChallengeOf:0n, latestApplicationOf:0n, isVerified:false, feeToken:p.honey, arbitrationCost:8n, stakeToken:p.honey, applicationBond:10n, challengeBond:20n, responseBond:30n, challengeDuration:40, responseDuration:50, withdrawableBalanceOf:0n, balanceOf:100n };
    return encodeFunctionResult({ abi: v3Abi, functionName: decoded.functionName, result: values[decoded.functionName] } as never);
  });
  const rpc = { chain: async () => 31337, block: async () => ({ hash, number: 1n, timestamp: 100n }), call };
  const quote = await identityFlow(p, { account }, rpc);
  expect(quote).toMatchObject({ singleTxApplySupported: true, approveAndCallSupported: true, registryAllowance: '0' });
  const result = await identityFlow(p, { account, action: 'approve-and-apply', amount: '10', evidenceHash: evidence }, rpc);
  expect('tx' in result && result.tx).toMatchObject({ to: p.honey, from: account, value: '0' });
});
