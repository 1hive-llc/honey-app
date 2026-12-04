import { actor, block, core, fixture, kit, profile as base } from './synthetic-chain.js';
import { query } from './queries.js';
import type { Runner } from './server.js';
import type { Profile } from './profile.js';

const hour = 3600n;
const fixtureTime = Date.UTC(2026, 0, 8, 12);

export function syntheticApp(options: Parameters<typeof fixture>[0] = {}) {
  const hoursAgo = (hours: bigint) => BigInt(fixtureTime / 1000) - hours * hour;
  const contracts = {
    agreement: '0x1111000000000000000000000000000000000001',
    conviction: '0x1111000000000000000000000000000000000002',
    decision: '0x1111000000000000000000000000000000000003',
    honey: '0x1111000000000000000000000000000000000004',
  } as const;
  const profile: Profile = { ...base, dao: '0x1111000000000000000000000000000000000005', honey: contracts.honey,
    ...(options.appeal ? { appealKit: kit } : {}), stake: { core, courtId: '1' }, contracts };
  const voteTiming = { start: hoursAgo(18n), duration: 7n * 24n * hour };
  const deps = {
    ...fixture({ convictionStates: true, challenge: true, stakePhase: 0, ...options }, contracts, voteTiming),
    juryClock: async () => 1760000000n,
  };
  const sampleAccount = '0x3333333333333333333333333333333333333333';
  const sampleToken = {address:contracts.honey,symbol:'HNY',decimals:18};
  const sampleDecision = {id:'18',title:'Treasury rebalance',status:'Open',context:null,creator:null,executionScript:'0x00000001',closeAfter:null,enactedAt:null,power:'12000000000000000000',token:sampleToken,court:null,block:'7654321',data:{yea:'30000000000000000000',nay:'10000000000000000000',totalPower:'100000000000000000000',startDate:String(hoursAgo(36n)),snapshotBlock:'7654320',canExecute:false,setting:{supportRequiredPct:'500000000000000000',minAcceptQuorumPct:'200000000000000000',voteTime:'604800'},voter:{canVote:true,state:'Absent'}}};
  const run: Runner = q => {
    if (q.op === 'identity') return Promise.resolve({
      block: String(block),
      identity: { account: q.account, verified: q.account.toLowerCase() === actor,
        applicationId: '0', disputeId: '0', applicationStatus: q.account.toLowerCase() === actor ? 'verified' : 'none' },
    });
    if (q.op === 'detail' && q.kind === 'proposals') return query(profile, q, deps).then(result => {
      if (!('data' in result) || !result.data) return result;
      const createdAt = String(hoursAgo(8n + (26n - BigInt(q.id)) * 4n));
      return {
        ...result,
        metadata: { ...('metadata' in result ? result.metadata : null), createdAt },
        ...(q.id === '21' && {
          data: { ...result.data, submitter: '0x1111111111111111111111111111111111111111' },
          challengeOpenedAt: new Date(Number(hoursAgo(12n)) * 1000).toISOString(),
        }),
        ...(q.id === '20' && { display:{ currentShare:0.31, neededShare:0.5, forecastShare:0.6, yoursShare:0.1, othersShare:0.21, outcome:'mayPass', extraSupportNeeded:null, blocksToPass:69120 } }),
      };
    });
    if (q.op === 'identity-flow' && !q.input.action && q.input.account.toLowerCase() === sampleAccount) return Promise.resolve({available:'0'});
    if ('account' in q && q.account?.toLowerCase() === sampleAccount) {
      if (q.op === 'action-deposit') return Promise.resolve({lockedRaw:q.id === '20' ? '5000000000000000000' : '0'});
      if (q.op === 'decisions') return Promise.resolve({rows:[sampleDecision],hasNext:false,token:sampleToken,currentBalance:'80000000000000000000'});
      if (q.op === 'decision' && q.id === '18') return Promise.resolve(sampleDecision);
      if (q.op === 'support-summary') return Promise.resolve({totalStakeRaw:'7000000000000000000',walletBalanceRaw:'80000000000000000000',unallocatedRaw:'73000000000000000000',token:sampleToken,proposals:[{proposalId:'20',stakeRaw:'7000000000000000000'}]});
      if (q.op === 'identity-bond') return Promise.resolve({lockedRaw:'3000000000000000000',totalLockedRaw:'3000000000000000000'});
      if (q.op === 'agreement-deposits') return Promise.resolve({lockedRaw:'5000000000000000000',claimableRaw:'2000000000000000000'});
      if (q.op === 'own-challenges') return Promise.resolve({complete:true,rows:[{actionId:'21',appId:'21',kind:'proposals',state:'Settled',active:false},{actionId:'12',appId:'12',kind:'proposals',state:'Waiting',active:true,collateralToken:sampleToken.address,collateralRaw:'4000000000000000000'}]});
    }
    return query(profile,q,deps);
  };
  return { profile, run, fixtureTime };
}
