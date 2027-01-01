import { AsyncLocalStorage } from 'node:async_hooks';
import { boundedFetch, createLogHistory, maxRequestLogCalls, maxScanCalls, type HistoryScan } from './log-history.js';
import { countedFetch, type CountRpc } from './rpc-metrics.js';
import { indexedProposal, indexedProposalPage, indexedDecision, indexedSupport, indexedSupportHistory, indexedCaseCandidates, indexedAccountProposals, indexedChallengeEvents, indexedCourtEvidence, indexedCourtHistory } from '@1hive/honey-sdk/web/subgraph';
import { buildIntent } from '@1hive/honey-sdk/intents';
import { agreementAddress, buildSettleActionPreview } from '@1hive/honey-sdk/onehive/tools/celeste';
import { readIdentityBond, readDecisionAccount, readOwnChallenges, readAgreementDeposits, readActionDeposit, readAccountProposalPage } from '@1hive/honey-sdk/account';
import { proposalConvictionDisplay } from './conviction-display.js';
import { readChallengeOpened } from '@1hive/honey-sdk/agreement';
import { parseAbiItem } from 'viem';
import { readConvictionParameters, readProposalVoterStake, readStakeHistory, readAccountSupport, type StakeHistoryLog } from '@1hive/honey-sdk/conviction';
import { readTokenBalance } from '@1hive/honey-sdk/token';
import { previewConvictionExecution, type ConvictionExecuteInput } from '@1hive/honey-sdk/web/conviction-execute';
import { queryCaseActions, type CaseActionPreview, type CaseActionQuote } from '@1hive/honey-sdk/web/case-actions';
import { identityFlow, type IdentityFlow } from '@1hive/honey-sdk/web/identity-flow';
import { identityStatus } from '@1hive/honey-sdk/identity-status';
import { createPublicClient, decodeEventLog, type Hex, encodeFunctionData, hexToString, http, keccak256 } from 'viem';
import { createViemChainClient, type ChainClient, type ContractReadRequest } from '@1hive/honey-sdk/onehive/clients/chain';
import { listGardenProposals, type GardenProposalSummary } from '@1hive/honey-sdk/onehive/clients/garden';
import { ProposalNotFound, readConvictionProposal, buildAddProposalPreview, convictionVotingAddress } from '@1hive/honey-sdk/onehive/tools/governance';
import { readDecisionVote, decisionVotingAddress } from '@1hive/honey-sdk/onehive/tools/decision';
import { disputableVotingAbi } from '@1hive/honey-sdk/abis/disputableVoting';
import { agreementAbi } from '@1hive/honey-sdk/abis/agreement';
import { convictionVotingAbi } from '@1hive/honey-sdk/abis/convictionVoting';
import { readAgreementCourtStatus } from '@1hive/honey-sdk/onehive/tools/agreement-court';
import { pageSize, validId, QueryFailure, type IndexedState, type Area, type Kind, type Profile } from './profile.js';
import type { HexAddress } from '@1hive/honey-sdk/onehive/schemas';

import { evidenceEvent, observeJury, previewBallot, readPartyEvidence, type Ballot, type JuryDeps, type JuryRequest } from '@1hive/honey-sdk/web/jury';
import { readSettlement } from '@1hive/honey-sdk/web/settlement';
import { readJuryTiming } from '@1hive/honey-sdk/web/jury-timing';
import { discoverKeeperReopen, keeperPeriodEvent, keeperRewardEvent, keeperStakeEvent, keeperTransferEvent, keeperVoteEvent, queryKeeperAction, readKeeperCase, readKeeperGroup, readKeeperStanding, type KeeperAction } from '@1hive/honey-sdk/web/keeper';
import { formatUnits, parseUnits } from 'viem';
import { erc20Abi } from '@1hive/honey-sdk/abis/erc20';
import { buildHoneyApprovalPreview } from '@1hive/honey-sdk/onehive/tools/honey';
import { buildProposalTokenPreview } from '@1hive/honey-sdk/onehive/tools/governance';
import { previewDecisionVote, previewDecisionExecution, type DecisionExecutePreviewInput, type DecisionVotePreviewInput } from '@1hive/honey-sdk/web/decision-preview';
import { queryStakeAllowance, type StakeAllowancePreview } from '@1hive/honey-sdk/web/stake-allowance';
import { queryAppealWindow } from '@1hive/honey-sdk/web/appeal-window';
import { queryEscalation, type EscalationQuote, type EscalationPreview } from '@1hive/honey-sdk/web/escalation';
import { queryPartyEvidence, type PartyEvidenceQuote, type PartyEvidencePreview } from '@1hive/honey-sdk/web/party-evidence';
import { queryChallenge, type ChallengeQuote, type ChallengePreview } from '@1hive/honey-sdk/web/challenge';
import { queryStake, type StakeDeps, type StakePreview, type StakeRead } from '@1hive/honey-sdk/web/stake';
import { parseAbi, type Address } from 'viem';
import { coreAbi, classicAbi } from '@1hive/honey-sdk/kleros-abis';

export { QueryFailure };
export type ProposalInput = { from: HexAddress; beneficiary: HexAddress; title: string; link: string; amount: string; stable: boolean };
export type Query = ({op:'account-proposals'; account:HexAddress; page:number} | {op:'escalation-approval'; input:EscalationPreview} | { op:'settle-preview'; input:{account:HexAddress; actionId:string} } | { op: 'retrieve-preview'; input: { account: HexAddress; amount: string } } | { op: 'action-deposit'; kind: Kind; id: string; account: HexAddress } | { op: 'agreement-deposits'; account: HexAddress } | { op: 'own-challenges'; account: HexAddress } | { op: 'identity-bond'; account: HexAddress } | { op: 'decision-account'; id: string; account: HexAddress } | { op: 'decisions'; page: number; account?: HexAddress } | { op: 'decision'; id: string; account?: HexAddress } | { op: 'decision-execute-preview'; input: DecisionExecutePreviewInput } | { op: 'conviction-execute-preview'; input: ConvictionExecuteInput } | { op: 'case-actions'; input: CaseActionQuote } | { op: 'case-action-preview'; input: CaseActionPreview } | { op: 'identity-flow'; input: IdentityFlow } | { op: 'challenge-approval'; input: { kind: Kind; id: string; account: HexAddress; blockHash?: string | undefined; offerHny: string; context: string } } | { op: 'conviction-preview'; input: { id: string; account: HexAddress; amount: string; direction?: 'withdraw' } } | { op: 'identity'; account: HexAddress } | { op: 'list'; area: Area; page: number; state?: IndexedState; includeResolved?: boolean } | { op: 'detail'; kind: Kind; id: string; account?: HexAddress } | { op: 'wallet-balance'; account: HexAddress } | { op: 'support-summary'; account: HexAddress } | { op: 'preview'; input: ProposalInput } | { op: 'jury'; input: JuryRequest } | { op: 'jury-preview'; input: Ballot } | { op: 'settlement'; kind: Kind; id: string } | { op: 'appeal'; kind: Kind; id: string } | { op: 'escalation'; input: EscalationQuote } | { op: 'escalation-preview'; input: EscalationPreview } | { op: 'evidence'; input: PartyEvidenceQuote } | { op: 'evidence-preview'; input: PartyEvidencePreview } | { op: 'challenge'; input: ChallengeQuote } | { op: 'challenge-preview'; input: ChallengePreview } | { op: 'decision-preview'; input: DecisionVotePreviewInput } | { op: 'stake-allowance'; input: StakeAllowancePreview } | { op: 'jury-inbox'; account: HexAddress; page: number } | { op: 'keeper-cases'; account: HexAddress; page: number } | { op: 'keeper'; account?: HexAddress; reopen?: true } | { op: 'keeper-collect-preview'; input: KeeperAction } | { op: 'keeper-queue-preview'; input: KeeperAction } | { op: 'keeper-reopen-preview'; input: KeeperAction } | { op: 'stake'; input: StakeRead } | { op: 'stake-preview'; input: StakePreview }) & {indexFloor?:string};
type Candidate = { kind: Kind; id: string; title: string; state: string; link?: string };
type DecisionStart = { creator: HexAddress; context: `0x${string}`; executionScript: `0x${string}` };
type KeeperCase = Awaited<ReturnType<typeof readKeeperCase>>;
type KeeperHistory = { dates: Record<string, string>; reasons: string[]; amounts: { lostRaw: string; feeRaw?: string; stakeShareRaw?: string; walletShareRaw?: string } | null };
type Deps = { keeperHistory?: (view: Awaited<ReturnType<typeof observeJury>>, summary: KeeperCase, account: Address, block: bigint) => Promise<KeeperHistory>; proposalMetadata?: (id: bigint, block: bigint, floor?: bigint) => Promise<{title:string;link:string;submitter:Address;amount:bigint;stable:boolean;beneficiary:Address;actionId:bigint;createdAt?:string} | null>; accountChallenges?: (agreement: HexAddress, from: bigint, to: bigint, head?:bigint, floor?:bigint) => Promise<readonly { actionId: bigint; challengeId: bigint; blockNumber: bigint; logIndex: number }[]>; decisionExecuted?: (id: bigint, from: bigint, to: bigint, floor?: bigint) => Promise<bigint | null>; decisionStart?: (id: bigint, block: bigint, observedBlock: bigint, floor?: bigint) => Promise<DecisionStart | null>; stakeHistoryEvents?: (address: HexAddress, proposalId: bigint, from: bigint, to: bigint, head?:bigint, floor?:bigint) => Promise<readonly StakeHistoryLog[]>; stakeCountEvents?: (address: HexAddress, proposalId: bigint, from: bigint, to: bigint) => Promise<readonly StakeHistoryLog[]>; challengeEvents?: (agreement: HexAddress, actionId: bigint, challengeId: bigint, from: bigint, to: bigint, floor?: bigint) => Promise<readonly { actionId: bigint; challengeId: bigint; blockNumber: bigint }[]>; client: ChainClient; drawCode?: (address: Address, blockHash: string) => Promise<string | undefined>; canonical?: (block:number,hash:string)=>Promise<boolean>; index: typeof listGardenProposals; jury?: JuryDeps; juryClock?: (block: bigint) => Promise<bigint | undefined>; stake?: StakeDeps };
type CourtAction = NonNullable<NonNullable<Awaited<ReturnType<typeof readAgreementCourtStatus>>['data']>['action']>;

const logBudget = new AsyncLocalStorage<{ remaining: number }>();

// The SDK validates index identity, fork and freshness. Its range helpers
// accept a short lag, so RPC fills only the blocks beyond a usable index.
async function indexedRange<T extends { blockNumber: bigint }>(from: bigint, to: bigint,
  indexed: (request: typeof fetch) => Promise<T[] | null>,
  readTail: (from: bigint, to: bigint) => Promise<readonly T[]>) {
  let indexedBlock: number | undefined;
  const rows = await indexed(async (input, init) => {
    const response = await boundedFetch(input, init);
    try {
      indexedBlock = (await response.clone().json()).data?._meta?.block?.number;
    } catch { /* The SDK rejects malformed results. */ }
    return response;
  });
  if (!rows || indexedBlock === undefined || !Number.isSafeInteger(indexedBlock) || BigInt(indexedBlock) < from) return null;
  const covered = BigInt(indexedBlock);
  if (rows.some(row => row.blockNumber > covered)) return null;
  return covered >= to ? rows : [...rows, ...await readTail(covered + 1n, to)];
}

function indexAddresses(p: Profile) {
  return {
    convictionVoting: convictionVotingAddress(p.contracts.conviction),
    decisionVoting: decisionVotingAddress(p.contracts.decision),
    agreement: agreementAddress(p.contracts.agreement),
    honey: p.honey,
  };
}

export async function findFirstBlock(from: bigint, to: bigint, test: (block: bigint) => Promise<boolean>, probes = 8): Promise<bigint> {
  let left = from, right = to;
  while (left < right) {
    const span = right - left;
    const points: bigint[] = [];
    if (span <= BigInt(probes)) {
      for (let b = left; b < right; b++) points.push(b);
    } else {
      let prev = left - 1n;
      for (let i = 1; i <= probes; i++) {
        const pt = left + (span * BigInt(i)) / BigInt(probes + 1);
        if (pt > prev && pt < right) { points.push(pt); prev = pt; }
      }
      if (!points.length) points.push(left);
    }
    const results = await Promise.all(points.map(test));
    const hit = results.findIndex(Boolean);
    if (hit >= 0) {
      right = points[hit]!;
      if (hit > 0) left = points[hit - 1]! + 1n;
    } else {
      left = points[points.length - 1]! + 1n;
    }
  }
  return left;
}

type KeeperRewardLog = {
  blockNumber: bigint | null;
  blockHash: Hex | null;
  transactionHash: Hex;
  logIndex: number;
  timestamp?: string;
  args: { _account: Address; _amountPnk: bigint; _amountFee: bigint; _feeToken: Address };
};
type SettledHistoryEntry = { end: bigint; endHash: string; settledDate: string | null; rewards: readonly KeeperRewardLog[] };

export function liveDependencies(p: Profile, options: {
  cacheDisplayMetadata?: boolean; batchRpc?: boolean; scan?: HistoryScan; countRpc?: CountRpc;
} = {}): Deps {
  const rpcFetch = options.countRpc ? countedFetch(options.countRpc, boundedFetch) : boundedFetch;
  const history = options.scan ? undefined : createLogHistory(p, options.countRpc);
  const scan: HistoryScan = options.scan ?? (filter => history!(logBudget.getStore())(filter));
  const indexDeployment = indexAddresses(p);
  const cache = new Map<string,{result:unknown;expires:number}>();
  const settledHistoryCache = new Map<string, SettledHistoryEntry>();
  const settledHistoryPending = new Map<string, Promise<SettledHistoryEntry | null>>();
  const displayFetch: typeof fetch = async (input,init) => {
    let key: string | undefined, requestId: unknown, batch=false;
    try {
      const parsed=JSON.parse(typeof init?.body === 'string' ? init.body : 'null');
      batch=Array.isArray(parsed); const call=batch && parsed.length===1 ? parsed[0] : parsed;
      const tx=call?.params?.[0]; requestId=call?.id;
      if (call?.method==='eth_call' && typeof tx?.to==='string' && ['0x95d89b41','0x313ce567'].includes(tx.data) && !tx.from && !tx.value) key=JSON.stringify([tx.to.toLowerCase(),tx.data]);
    } catch { /* An unrecognised request is never cached. */ }
    const hit=key && cache.get(key);
    if(hit && hit.expires>Date.now()) return new Response(JSON.stringify(batch ? [{jsonrpc:'2.0',id:requestId,result:hit.result}] : {jsonrpc:'2.0',id:requestId,result:hit.result}),{headers:{'content-type':'application/json'}});
    const response=await rpcFetch(input,init);
    if(key) {const body=await response.text(); try {const decoded=JSON.parse(body); const parsed=Array.isArray(decoded)&&decoded.length===1 ? decoded[0] : decoded; if(parsed.result && !parsed.error) {if(cache.size>=64)cache.delete(cache.keys().next().value!);cache.set(key,{result:parsed.result,expires:Date.now()+60000});}} catch {} return new Response(body,{headers:{'content-type':'application/json'}});}
    return response;
  };
  const transport = http(p.rpcUrl, { fetchFn: options.cacheDisplayMetadata ? displayFetch : rpcFetch, batch: (options.cacheDisplayMetadata || options.batchRpc) ? {batchSize: 32, wait: 10} : false, timeout: 6000, retryCount: 0,
    methods: { include: ['eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getBlockByHash', 'eth_call', 'eth_getCode', 'eth_estimateGas', 'eth_getTransactionReceipt'] } });
  const client = createViemChainClient({ chainId: p.chainId, rpcUrl: p.rpcUrl, transport });
  const rpc = createPublicClient({ transport });
  const canonicalBlocks=new Map<number,{hash:string;expires:number}>();
  const canonicalPending=new Map<number,Promise<string | null>>();
  const canonical=async (number:number,hash:string)=>{
    const cached=canonicalBlocks.get(number);let actual=cached && cached.expires>Date.now() ? cached.hash : undefined;
    if(!actual){
      let pending=canonicalPending.get(number);
      if(!pending){pending=rpc.getBlock({blockNumber:BigInt(number)}).then(block=>block.hash).finally(()=>canonicalPending.delete(number));canonicalPending.set(number,pending);}
      const fetched=await pending;if(!fetched)return false;actual=fetched;
      if(canonicalBlocks.size>=32)canonicalBlocks.delete(canonicalBlocks.keys().next().value!);canonicalBlocks.set(number,{hash:actual,expires:Date.now()+1000});
    }
    return actual.toLowerCase()===hash.toLowerCase();
  };
  const logPageSize = BigInt(p.logsPageBlocks);

  const keeperHistory: NonNullable<Deps['keeperHistory']> = async (view, summary, account, toBlock) => {
    const result: KeeperHistory = { dates: {}, reasons: [], amounts: null };
    if (p.evidenceFromBlock === undefined || view.jury.roundId !== '0') return result;
    const first = BigInt(p.evidenceFromBlock);
    if (first > toBlock) return result;
    const { core, coreId, kit, jury } = view;
    const budget = logPageSize * 5n;
    const canReadHistory = toBlock - first < budget;
    const rewardLogPages = async (): Promise<readonly KeeperRewardLog[] | null> => {
      const scanRewards = (fromBlock: bigint, toBlockArg: bigint) =>
        scan({ address: core, event: keeperRewardEvent, strict: true,
          args: { _disputeID: coreId, _roundID: 0n }, fromBlock, toBlock: toBlockArg }) as Promise<readonly KeeperRewardLog[]>;
      if (canReadHistory) return scanRewards(first, toBlock);
      const cacheKey = `${core.toLowerCase()}:${coreId}:${view.jury.roundId}:${summary.periodStartedAt}:${summary.repartitions}:${String(first)}`;
      if (options.cacheDisplayMetadata) {
        const cached = settledHistoryCache.get(cacheKey);
        if (cached && cached.end <= toBlock && await canonical(Number(cached.end), cached.endHash).catch(() => false)) {
          if (cached.settledDate) result.dates.settled = cached.settledDate;
          return cached.rewards;
        }
        const inflight = settledHistoryPending.get(cacheKey);
        if (inflight) {
          const entry = await inflight;
          if (entry && entry.end <= toBlock) {
            if (entry.settledDate) result.dates.settled = entry.settledDate;
            return entry.rewards;
          }
          return null;
        }
      }
      const compute = async (): Promise<SettledHistoryEntry | null> => {
        // Settlement advances a monotonic seat cursor. Find the settlement
        // transactions without scanning every block back to deployment.
        const periodStartedAt = BigInt(summary.periodStartedAt);
        let searchFrom = first;
        // Verified private test DAO fork (31337) only: when the verified fork pin block is strictly
        // earlier than Execution period start (summary.periodStartedAt), block-timestamp monotonicity
        // proves executionStart > pinBlock, so no settlement reward event can exist at or before the
        // pin. Otherwise (pre-pin execution), keep searchFrom = first so pre-pin history is never truncated.
        const localStart = p.verifiedTestDao && p.chainId === 31337 && p.localProposalFromBlock !== undefined
          ? BigInt(p.localProposalFromBlock) : undefined;
        if (localStart !== undefined && localStart > first && localStart <= toBlock) {
          const pinBlock = await rpc.getBlock({ blockNumber: localStart - 1n });
          if (pinBlock.timestamp < periodStartedAt) searchFrom = localStart;
        }
        const executionStart = await findFirstBlock(searchFrom, toBlock, async blockNumber =>
          (await rpc.getBlock({ blockNumber })).timestamp >= periodStartedAt);
        const cursor = async (blockNumber: bigint) =>
          (await client.readContract<{ repartitions: bigint }>({
            address: core, abi: coreAbi, functionName: 'getRoundInfo', args: [coreId, 0n], blockNumber
          })).repartitions;
        const [start, end] = await Promise.all([
          findFirstBlock(executionStart, toBlock, async block => (await cursor(block)) > 0n),
          findFirstBlock(executionStart, toBlock, async block => (await cursor(block)) >= BigInt(summary.repartitions))
        ]);
        if (end - start >= budget) return null;
        const finish = await rpc.getBlock({ blockNumber: end });
        const settledDate = finish.timestamp.toString();
        const rewards = await scanRewards(start, end);
        const entry: SettledHistoryEntry = { end, endHash: finish.hash ?? '', settledDate, rewards };
        if (options.cacheDisplayMetadata && finish.hash) {
          if (settledHistoryCache.size >= 64) settledHistoryCache.delete(settledHistoryCache.keys().next().value!);
          settledHistoryCache.set(cacheKey, entry);
        }
        return entry;
      };
      const pending = compute();
      if (options.cacheDisplayMetadata) {
        settledHistoryPending.set(cacheKey, pending);
        void pending.finally(() => { if (settledHistoryPending.get(cacheKey) === pending) settledHistoryPending.delete(cacheKey); });
      }
      const entry = await pending;
      if (!entry) return null;
      if (entry.settledDate) result.dates.settled = entry.settledDate;
      return entry.rewards;
    };
    const timestamp = async (log: { blockNumber: bigint | null; blockHash: Hex | null }) => {
      if (log.blockNumber === null || !log.blockHash || !await canonical(Number(log.blockNumber), log.blockHash)) return null;
      return (await rpc.getBlock({ blockHash: log.blockHash })).timestamp.toString();
    };
    const indexedHistory = p.subgraph
      ? await indexedCourtHistory(p.subgraph, coreId, 0n, account, first, toBlock, toBlock, indexDeployment, boundedFetch, 0n, canonical)
      : null;
    let rewards: readonly KeeperRewardLog[] | null = null;
    if (indexedHistory && indexedHistory.indexBlock >= first) {
      const tailFrom = indexedHistory.indexBlock + 1n;
      const hasTail = tailFrom <= toBlock;
      const [tailPeriods, tailVotes, tailRewards] = await Promise.all([
        hasTail ? scan({ address: core, event: keeperPeriodEvent, strict: true, args: { _disputeID: coreId }, fromBlock: tailFrom, toBlock }).catch(() => []) : Promise.resolve([]),
        hasTail && jury.seats.some(seat => seat.voted) ? scan({ address: kit, event: keeperVoteEvent, strict: true, args: { _coreDisputeID: coreId, _juror: account }, fromBlock: tailFrom, toBlock }).catch(() => []) : Promise.resolve([]),
        hasTail && summary.settled ? (scan({ address: core, event: keeperRewardEvent, strict: true, args: { _disputeID: coreId, _roundID: 0n }, fromBlock: tailFrom, toBlock }).catch(() => null) as Promise<readonly KeeperRewardLog[] | null>) : Promise.resolve([] as readonly KeeperRewardLog[]),
      ]);
      const tailPeriodDates = await Promise.all(tailPeriods.slice(-5).map(async log => ({
        period: log.args._period,
        date: await timestamp(log).catch(() => null),
      })));
      const allPeriodDates = [
        ...indexedHistory.periods.map(entry => ({ period: entry.period, date: String(entry.timestamp) })),
        ...tailPeriodDates,
      ];
      for (const entry of allPeriodDates.slice(-5)) {
        const phase = ['evidence', 'commit', 'vote', 'appeal', 'execution'][entry.period];
        if (entry.date && phase) result.dates[phase] = entry.date;
      }
      const combinedVotes: { justification: string; voteIds: readonly bigint[]; choice: bigint; canonicalVerified: boolean; blockNumber: bigint | null; blockHash: Hex | null }[] = [
        ...indexedHistory.votes.map(v => ({ justification: v.justification, voteIds: v.voteIds, choice: v.choice, canonicalVerified: true, blockNumber: v.blockNumber, blockHash: null })),
        ...tailVotes.map(v => ({ justification: v.args._justification, voteIds: v.args._voteIDs, choice: v.args._choice, canonicalVerified: false, blockNumber: v.blockNumber, blockHash: v.blockHash })),
      ];
      for (const vote of combinedVotes.slice(-16)) {
        if (vote.justification.length <= 500 && vote.voteIds.every(id => jury.seats.some(seat => seat.voteId === String(id) && seat.choice === String(vote.choice))) &&
            (vote.canonicalVerified || (vote.blockHash && vote.blockNumber !== null && await canonical(Number(vote.blockNumber), vote.blockHash)))) {
          result.reasons.push(vote.justification);
        }
      }
      if (summary.settled) {
        if (tailRewards === null) {
          rewards = await rewardLogPages().catch(() => null);
        } else {
          const indexedRewardLogs: KeeperRewardLog[] = indexedHistory.rewards.map(entry => ({
            blockNumber: entry.blockNumber,
            blockHash: null,
            transactionHash: entry.transactionHash,
            logIndex: entry.logIndex,
            timestamp: String(entry.timestamp),
            args: { _account: entry.account, _amountPnk: entry.amountPnk, _amountFee: entry.amountFee, _feeToken: entry.feeToken },
          }));
          const combined = [...indexedRewardLogs, ...tailRewards];
          if (combined.length > 0) {
            rewards = combined;
          } else {
            rewards = await rewardLogPages().catch(() => null);
          }
        }
      }
    } else {
      const [periods, votes, fallbackRewards] = await Promise.all([
        canReadHistory ? scan({ address: core, event: keeperPeriodEvent, strict: true, args: { _disputeID: coreId }, fromBlock: first, toBlock }).catch(() => []) : [],
        canReadHistory && jury.seats.some(seat => seat.voted) ? scan({ address: kit, event: keeperVoteEvent, strict: true, args: { _coreDisputeID: coreId, _juror: account }, fromBlock: first, toBlock }).catch(() => []) : [],
        summary.settled ? rewardLogPages().catch(() => null) : null
      ]);
      rewards = fallbackRewards;
      await Promise.all(periods.slice(-5).map(async log => {
        const date = await timestamp(log).catch(() => null);
        const phase = ['evidence', 'commit', 'vote', 'appeal', 'execution'][log.args._period];
        if (date && phase) result.dates[phase] = date;
      }));
      for (const vote of votes.slice(-16)) {
        if (vote.args._justification.length <= 500 && vote.args._voteIDs.every(id => jury.seats.some(seat => seat.voteId === String(id) && seat.choice === String(vote.args._choice))) &&
            vote.blockHash && vote.blockNumber !== null && await canonical(Number(vote.blockNumber), vote.blockHash)) result.reasons.push(vote.args._justification);
      }
    }
    if (!rewards?.length || rewards.length > 128) return result;
    if (!(await Promise.all(rewards.map(log => log.timestamp !== undefined ? true : (log.blockHash && log.blockNumber !== null ? canonical(Number(log.blockNumber), log.blockHash) : false)))).every(Boolean)) return result;
    if (!result.dates.settled) {
      let latestSettled: bigint | null = null;
      for (const log of rewards) {
        const raw = log.timestamp ?? await timestamp(log).catch(() => null);
        if (raw !== null) {
          const ts = BigInt(raw);
          if (latestSettled === null || ts > latestSettled) latestSettled = ts;
        }
      }
      if (latestSettled !== null) result.dates.settled = String(latestSettled);
    }
    const actual = rewards.filter(log => log.args._account.toLowerCase() === account.toLowerCase());
    if (!actual.length) return result;
    const lost = actual.reduce((sum, log) => sum + (log.args._amountPnk < 0n ? -log.args._amountPnk : 0n), 0n);
    const fees = actual.reduce((sum, log) => sum + log.args._amountFee, 0n);
    result.amounts = { lostRaw: String(lost) };
    if (fees > 0n && actual.every(log => log.args._feeToken.toLowerCase() === p.honey.toLowerCase())) result.amounts.feeRaw = String(fees);
    const positive = actual.filter(log => log.args._amountPnk > 0n);
    if (positive.length && jury.riskToken?.toLowerCase() === p.honey.toLowerCase()) {
      let staked = 0n, wallet = 0n;
      try {
        const module = await client.readContract<Address>({ address: core, abi: coreAbi, functionName: 'sortitionModule', blockNumber: toBlock });
        for (const log of positive) {
          const receipt = await rpc.getTransactionReceipt({ hash: log.transactionHash });
          if (receipt.status !== 'success') throw Error();
          if (log.blockHash !== null) {
            if (receipt.blockHash !== log.blockHash) throw Error();
          } else {
            if (log.blockNumber === null || receipt.blockNumber !== log.blockNumber || !receipt.blockHash || !await canonical(Number(receipt.blockNumber), receipt.blockHash)) throw Error();
          }
          const preceding = receipt.logs.find(item => item.logIndex === log.logIndex - 1);
          if (!preceding) throw Error();
          if (preceding.address.toLowerCase() === module.toLowerCase()) {
            const event = decodeEventLog({ abi: [keeperStakeEvent], data: preceding.data, topics: preceding.topics });
            if (event.args._address.toLowerCase() !== account.toLowerCase()) throw Error();
            staked += log.args._amountPnk;
          } else if (preceding.address.toLowerCase() === p.honey.toLowerCase()) {
            const event = decodeEventLog({ abi: [keeperTransferEvent], data: preceding.data, topics: preceding.topics });
            if (event.args.from.toLowerCase() !== core.toLowerCase() || event.args.to.toLowerCase() !== account.toLowerCase() ||
                event.args.value !== log.args._amountPnk) throw Error();
            wallet += log.args._amountPnk;
          } else throw Error();
        }
        if (staked) result.amounts.stakeShareRaw = String(staked);
        if (wallet) result.amounts.walletShareRaw = String(wallet);
      } catch { /* A reward destination requires its own receipt evidence. */ }
    }
    return result;
  };
  const jury: JuryDeps = {
    evidence: (address, disputeId, fromBlock, toBlock) =>
      scan({ address, event: evidenceEvent, strict: true, args: { disputeId }, fromBlock, toBlock }),
    ...(p.subgraph ? {
      indexedEvidence: (address, disputeId, fromBlock, toBlock) =>
        indexedRange(fromBlock, toBlock,
          async request => {
            const rows = await indexedCourtEvidence(p.subgraph!, disputeId, fromBlock, toBlock, toBlock, indexDeployment, request, 0n, canonical);
            return rows ? rows.map(row => ({
              args: { submitter: row.submitter, evidence: row.evidence },
              transactionHash: row.transactionHash,
              blockNumber: row.blockNumber,
            })) : null;
          },
          (start, end) => scan({ address, event: evidenceEvent, strict: true, args: { disputeId }, fromBlock: start, toBlock: end }),
        ),
    } : {}),
    async simulateBallot(to, account, args, blockNumber) {
      await rpc.call({ to, account, data: encodeFunctionData({ abi: classicAbi, functionName: 'castVote', args }), blockNumber });
    }
  };
  const stake: StakeDeps = {
    chain: () => rpc.getChainId(),
    block: () => rpc.getBlock({ blockTag: 'latest' }),
    blockByHash: hash => rpc.getBlock({ blockHash: hash }),
    call: (call, blockHash) => rpc.request({ method: 'eth_call', params: [call, { blockHash, requireCanonical: true }] })
  };
  const addedEvent = parseAbiItem('event StakeAdded(address indexed entity, uint256 indexed id, uint256 amount, uint256 tokensStaked, uint256 totalTokensStaked, uint256 conviction)');
  const withdrawnEvent = parseAbiItem('event StakeWithdrawn(address entity, uint256 indexed id, uint256 amount, uint256 tokensStaked, uint256 totalTokensStaked, uint256 conviction)');
  const challengeEvent = parseAbiItem('event ActionChallenged(uint256 indexed actionId, uint256 indexed challengeId)');
  const supportLogs = async (address: HexAddress, id: bigint, fromBlock: bigint, toBlock: bigint) => {
    const [added, withdrawn] = await Promise.all([
      scan({ address, event: addedEvent, args: { id }, fromBlock, toBlock, strict: true }),
      scan({ address, event: withdrawnEvent, args: { id }, fromBlock, toBlock, strict: true }),
    ]);
    return [...added.map(log => ({ account: log.args.entity, proposalId: log.args.id, amount: log.args.amount, added: true, blockNumber: log.blockNumber, logIndex: log.logIndex })),
      ...withdrawn.map(log => ({ account: log.args.entity, proposalId: log.args.id, amount: log.args.amount, added: false, blockNumber: log.blockNumber, logIndex: log.logIndex }))];
  };
  const stakeHistoryEvents: NonNullable<Deps['stakeHistoryEvents']> = async (address, id, from, to, head = to, floor = 0n) => {
    const fallback = (start: bigint, end: bigint) => supportLogs(address, id, start, end);
    const indexed = p.subgraph ? await indexedRange(from, to,
      request => indexedSupportHistory(p.subgraph!, id, from, to, head, indexDeployment, request, floor, canonical),
      fallback) : null;
    return indexed ?? fallback(from, to);
  };
  const challengeHistory = async (agreement: HexAddress, from: bigint, to: bigint, head: bigint, floor: bigint,
      args?: { actionId: bigint; challengeId: bigint }) => {
    const fallback = async (fromBlock: bigint, toBlock: bigint) => {
      const found = await scan({ address: agreement, event: challengeEvent, ...(args && { args }), fromBlock, toBlock, strict: true });
      return found.map(log => ({ ...log.args, blockNumber: log.blockNumber, logIndex: log.logIndex }));
    };
    const indexed = p.subgraph ? await indexedRange(from, to, async request => {
      const rows = await indexedChallengeEvents(p.subgraph!, from, to, head, indexDeployment, request, floor, canonical);
      return rows && args ? rows.filter(row => row.actionId === args.actionId && row.challengeId === args.challengeId) : rows;
    }, fallback) : null;
    return indexed ?? fallback(from, to);
  };
  // Pinned randomness code at an exact (canonical) quote block, on the same bounded transport as the quote reads.
  const drawCode = (address: Address, blockHash: string) => rpc.request({ method: 'eth_getCode', params: [address, { blockHash, requireCanonical: true }] as never }) as Promise<string | undefined>;
  return { keeperHistory, client, canonical, jury, stake, drawCode, proposalMetadata: async (id,block,floor=0n) => {
    if (p.subgraph) { const indexed = await indexedProposal(p.subgraph,id,block,boundedFetch,floor,indexDeployment,canonical); if (indexed) return indexed; }
    const event = parseAbiItem('event ProposalAdded(address indexed entity,uint256 indexed id,uint256 indexed actionId,string title,bytes link,uint256 amount,bool stable,address beneficiary)');
    const minimum = p.proposalFromBlock !== undefined && BigInt(p.proposalFromBlock) <= block ? BigInt(p.proposalFromBlock) : block > 9999n ? block - 9999n : 0n;
    const boundedStart = block - logPageSize * BigInt(maxScanCalls) + 1n;
    const historyStart = minimum > boundedStart ? minimum : boundedStart;
    const filter = { address: indexDeployment.convictionVoting, event, args: { id }, strict: true as const, toBlock: block };
    // Verified private test DAO fork (31337) only: a proposal created after the verified fork pin is read from the strict
    // post-pin part of the same bounded window first. Exactly one event is used; more than one is refused; none falls
    // through to the unchanged history lookup, whose scan reuses the post-pin range already read.
    const localStart = p.verifiedTestDao && p.chainId === 31337 && p.localProposalFromBlock !== undefined ? BigInt(p.localProposalFromBlock) : undefined;
    let matchingLogs = localStart !== undefined && localStart > historyStart && localStart <= block ? await scan({ ...filter, fromBlock: localStart }) : [];
    if (matchingLogs.length > 1) return null;
    if (matchingLogs.length === 0) matchingLogs = await scan({ ...filter, fromBlock: historyStart });
    if (matchingLogs.length !== 1) return null;
    const a = matchingLogs[0]!.args;
    try { let createdAt: string | undefined; if (matchingLogs[0]!.blockNumber !== null) try { createdAt=String((await rpc.getBlock({blockNumber:matchingLogs[0]!.blockNumber})).timestamp); } catch { /* Metadata remains useful if the timestamp is unavailable. */ } return {title:a.title.slice(0,160),link:hexToString(a.link),submitter:a.entity,amount:a.amount,stable:a.stable,beneficiary:a.beneficiary,actionId:a.actionId,...(createdAt ? {createdAt} : {})}; } catch { return null; }
  }, accountChallenges: (agreement, from, to, head = to, floor = 0n) =>
    challengeHistory(agreement, from, to, head, floor), decisionExecuted: async (id, from, to, floor=0n) => {
    if(p.subgraph){const result=await indexedDecision(p.subgraph,id,to,indexDeployment,boundedFetch,floor,canonical);if(result?.executedAt!==null && result?.executedAt!==undefined)return result.executedAt;}
    const found = await scan({address:decisionVotingAddress(p.contracts.decision),event:disputableVotingAbi[2],args:{voteId:id},fromBlock: from, toBlock: to,strict:true});
    if (found.length !== 1 || found[0]?.blockNumber == null) return null;
    return (await rpc.getBlock({blockNumber:found[0].blockNumber})).timestamp;
  }, decisionStart: async (id, block, observedBlock, floor=0n) => {
    if(p.subgraph){const result=await indexedDecision(p.subgraph,id,observedBlock,indexDeployment,boundedFetch,floor,canonical);if(result)return {creator:result.creator,context:result.context,executionScript:result.executionScript};}
    const found = await scan({ address: decisionVotingAddress(p.contracts.decision), event: disputableVotingAbi[0], args: { voteId: id }, fromBlock: block, toBlock: block, strict: true });
    if (found.length !== 1) return null;
    const { creator, context, executionScript } = found[0]!.args;
    return creator && context && executionScript ? { creator, context, executionScript } : null;
  }, stakeHistoryEvents, stakeCountEvents: supportLogs,
  challengeEvents: (agreement, actionId, challengeId, from, to, floor = 0n) =>
    challengeHistory(agreement, from, to, to, floor, { actionId, challengeId }), juryClock: async blockNumber => {
    const block = await rpc.getBlock({ blockNumber });
    return block.number === blockNumber && block.hash ? block.timestamp : undefined;
  }, index: params => listGardenProposals(params, {
    includeIndexMeta: true,
    graphqlRequest: async (url, query, variables) => {
      const response = await boundedFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(6000) });
      const result = await response.json();
      if (result.errors || !Array.isArray(result.data?.proposals) || result.data.proposals.length > pageSize + 1) throw new QueryFailure('unavailable');
      if (result.data.proposals.some((row: { organization?: { id?: string } } | null) =>
          row?.organization?.id?.toLowerCase() !== p.dao.toLowerCase())) throw new QueryFailure('unavailable');
      return result.data;
    }, subgraphUrl: p.env.GARDENS_SUBGRAPH_URL!
  }) };
}

// the pinned randomness code must be the trusted code at this exact block hash. Missing hash/reader or any mismatch or read
// failure is untrusted (shared by case-action draw steps and Keeper reopen-staking).
async function trustedDrawCode(p: Profile, deps: Deps, blockHash: string | undefined) {
  const pinAddress = p.drawRng, pinHash = p.drawRngCodeHash, readCode = deps.drawCode;
  if (!pinAddress || !pinHash || !readCode || !blockHash) return false;
  try { const code = await readCode(pinAddress, blockHash);
    return Boolean(code && code !== '0x' && keccak256(code as `0x${string}`) === pinHash.toLowerCase()); } catch { return false; }
}
const reopenProfile = (p: Profile) => Boolean(p.verifiedTestDao && p.jurySimulation && (p.chainId === 31337 || p.chainId === 100) && p.drawRng && p.drawRngCodeHash);
// reopen-api: block-pinned discovery on verified test-dao / fork pinned-RNG profiles; null (fail soft) on missing trust or read failure. Independent of waitingChanges.
async function keeperReopen(p: Profile, account: HexAddress, deps: Deps) {
  if (!deps.stake || !reopenProfile(p)) return null;
  try {
    const found = await discoverKeeperReopen(p, { account }, deps.stake);
    if (!await trustedDrawCode(p, deps, found.blockHash)) return null;
    return { action: found.action, block: found.block, blockHash: found.blockHash, available: found.available, phase: found.phase, disputesWithoutJurors: found.disputesWithoutJurors,
      ...('reason' in found && found.reason ? { reason: found.reason } : {}) };
  } catch { return null; }
}
async function snapshot(p: Profile, client: ChainClient) {
  if (await client.getChainId() !== p.chainId) throw new QueryFailure('wrong-chain');
  if (!client.getBlockNumber) throw new QueryFailure('unavailable');
  const block = p.checkpoint === undefined ? await client.getBlockNumber() : BigInt(p.checkpoint);
  // The same Agreement setting and app getter can appear repeatedly on one page.
  // Each entry is a view result scoped to this one block and request.
  const reads = new Map<string, Promise<unknown>>();
  const pinned: ChainClient = { ...client, getChainId: async () => p.chainId, getBlockNumber: async () => block, simulateContract: req => client.simulateContract({ ...req, blockNumber: block }),
    readContract<T>(req: ContractReadRequest) {
      const key = JSON.stringify([req.address, req.functionName, req.args ?? []], (_k, v) => typeof v === 'bigint' ? String(v) : v);
      if (!reads.has(key)) {
        const pending = client.readContract({ ...req, blockNumber: block });
        reads.set(key, pending);
        void pending.catch(() => { if (reads.get(key) === pending) reads.delete(key); });
      }
      return reads.get(key)! as Promise<T>;
    } };
  return { client: pinned, block: String(block) };
}

function classify(action: CourtAction) {
  const ch = action.latestChallenge;
  if (!ch) return 'No challenge';
  if (ch.state === 'Unknown') return 'Unknown';
  if (ch.disputeId === null) return 'No dispute';
  if (action.setting.kind === 'legacy-celeste') return 'Legacy Celeste';
  const court = ch.court;
  if (action.setting.kind !== 'configured-kleros-adapter' || !court || court.coreRuled === null ||
      court.coreRuled !== court.finalised || court.period === 'unknown' || court.period === null) return 'Unknown';
  if (ch.state === 'Disputed') {
    if (action.closed || !ch.active) return 'Unknown';
    return court.finalised ? 'Awaiting Agreement resolution' : 'Active Kleros case';
  }
  return !ch.active && court.finalised && court.adapterAgreementRuling === ch.agreementRuling ? 'Resolved' : 'Unknown';
}

async function courtStatus(p: Profile, record: { kind: Kind; id: string }, client: ChainClient) {
  const selector = record.kind === 'proposals' ? { proposalId: record.id } : { voteId: record.id };
  const result = await readAgreementCourtStatus({ chainId: p.chainId, ...(p.adapter ? { adapter: p.adapter } : {}), ...selector, ...(p.contracts.agreement ? { agreement:p.contracts.agreement } : {}) }, client, p.contracts);
  const action = result.data?.action;
  if (!result.ok || !action) return { state: 'Unknown' as const, reason: 'Agreement link unavailable or inconsistent.' };
  const ch = action.latestChallenge;
  return { state: classify(action), agreement: result.data!.agreement, actionId: action.actionId, closed: action.closed,
    app: action.app, collateralRequirementId: action.collateralRequirementId,
    setting: action.setting.settingId, arbitrator: action.setting.arbitrator, courtKind: action.setting.kind,
    challenge: ch?.challengeId ?? null, challenger: ch?.challenger ?? null, challengeState: action.challengeState, challengeActive: ch?.active ?? null, dispute: ch?.disputeId ?? null,
    agreementRuling: ch?.agreementRuling ?? null, core: ch?.court?.core ?? null,
    coreDispute: ch?.court?.coreDisputeId ?? null, courtId: ch?.court?.currentCourtId ?? null,
    period: ch?.court?.period ?? null, adapterFinalised: ch?.court?.finalised ?? null, coreRuled: ch?.court?.coreRuled ?? null,
    adapterRuling: ch?.court?.adapterAgreementRuling ?? null };
}

async function appDetail(p: Profile, kind: Kind, id: string, client: ChainClient) {
  if (kind === 'proposals') {
    try { return await readConvictionProposal({ proposalId: id, chainId: p.chainId }, client, p.contracts.conviction); }
    catch (error) { if (error instanceof ProposalNotFound) throw new QueryFailure('proposal-not-found'); throw error; }
  }
  const result = await readDecisionVote({ voteId: id, chainId: p.chainId }, { client, ...p.contracts });
  if (!result.ok || !result.data) throw new QueryFailure('unavailable');
  return result.data;
}

const tokenGetters = parseAbi(['function requestToken() view returns (address)', 'function stableToken() view returns (address)', 'function stakeToken() view returns (address)']);
async function tokenMetadata(p: Profile, client: ChainClient, getter: 'requestToken' | 'stableToken' | 'stakeToken') {
  try {
    const address = await client.readContract<Address>({ address: convictionVotingAddress(p.contracts.conviction), abi: tokenGetters, functionName: getter, args: [] });
    const [symbol, decimals] = await Promise.all([
      client.readContract<string>({ address, abi: erc20Abi, functionName: 'symbol', args: [] }),
      client.readContract<number>({ address, abi: erc20Abi, functionName: 'decimals', args: [] })
    ]);
    if (!/^0x[0-9a-f]{40}$/i.test(address) || /^0x0{40}$/i.test(address) || typeof symbol !== 'string' || !/^[a-zA-Z0-9._-]{1,16}$/.test(symbol) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;
    return { address, symbol, decimals };
  } catch { return null; }
}

async function decisionTokenMetadata(p: Profile, client: ChainClient, expected?: Address) {
  const metadata = async (address: Address) => {
    const [symbol, decimals] = await Promise.all([
      client.readContract<string>({address,abi:erc20Abi,functionName:'symbol',args:[]}),
      client.readContract<number>({address,abi:erc20Abi,functionName:'decimals',args:[]})
    ]);
    if (!/^0x[0-9a-f]{40}$/i.test(address) || /^0x0{40}$/i.test(address) || typeof symbol !== 'string' || !/^[a-zA-Z0-9._-]{1,16}$/.test(symbol) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;
    return {address,symbol,decimals};
  };
  try {
    // Where configured, the Honey token normally backs voting. Read its
    // metadata at the same pinned block while checking the actual voting token.
    const [address, candidate] = await Promise.all([
      client.readContract<Address>({address:decisionVotingAddress(p.contracts.decision),abi:disputableVotingAbi,functionName:'token',args:[]}),
      expected ? metadata(expected).catch(() => null) : null
    ]);
    if (candidate && candidate.address.toLowerCase() === address.toLowerCase()) return {...candidate,address};
    return await metadata(address);
  } catch { return null; }
}

function candidate(item: GardenProposalSummary): Candidate | null {
  const type = item.type?.toLowerCase();
  const kind = type === 'decision' ? 'votes' : type === 'proposal' || type === 'suggestion' ? 'proposals' : null;
  if (!kind || !item.number || !validId(item.number)) return null;
  return { kind, id: item.number, title: (item.title || '').slice(0, 500), state: (item.status || 'Unknown').slice(0, 60), ...(item.link ? { link: item.link.slice(0, 2048) } : {}) };
}

async function candidates(p: Profile, { area, page, state, indexFloor }: Extract<Query, { op: 'list' }>, deps: Deps, pinned?: Awaited<ReturnType<typeof snapshot>>) {
  const skip = (page - 1) * pageSize;
  if (area==='proposals' && p.subgraph && pinned) {
    const indexed=await indexedProposalPage(p.subgraph,BigInt(pinned.block),{convictionVoting:convictionVotingAddress(p.contracts.conviction),decisionVoting:decisionVotingAddress(p.contracts.decision),agreement:agreementAddress(p.contracts.agreement),honey:p.honey},page,boundedFetch,BigInt(indexFloor || 0),deps.canonical);
    if(indexed)return {items:indexed.rows,indexBlock:indexed.indexBlock,indexingErrors:false,hasNext:indexed.hasNext,scanned:indexed.rows.length,unknown:0};
  }
  let records: (Candidate | null)[];
  let indexBlock: string | null = null;
  let indexingErrors = false;
  if (p.verifiedTestDao || p.source === 'chain') {
    if (!pinned) throw new QueryFailure('unavailable');
    const abi = parseAbi(['function proposalCounter() view returns (uint256)', 'function ABSTAIN_PROPOSAL_ID() view returns (uint256)']);
    const [counter, abstain, votes] = await Promise.all([
      pinned.client.readContract<bigint>({ address: convictionVotingAddress(p.contracts.conviction), abi, functionName: 'proposalCounter' }),
      pinned.client.readContract<bigint>({ address: convictionVotingAddress(p.contracts.conviction), abi, functionName: 'ABSTAIN_PROPOSAL_ID' }),
      area === 'proposals' ? 0n : pinned.client.readContract<bigint>({ address: decisionVotingAddress(p.contracts.decision), abi: disputableVotingAbi, functionName: 'votesLength' })
    ]);
    const skipped = abstain > 0n && abstain < counter;
    const proposals = counter > 1n ? counter - 1n - (skipped ? 1n : 0n) : 0n;
    const proposalCount = area === 'votes' ? 0n : proposals;
    const voteCount = area === 'proposals' ? 0n : votes;
    const total = proposalCount + voteCount;
    records = [];
    for (let i = BigInt(skip); i < total && i < BigInt(skip + pageSize + 1); i++) {
      if (i < proposalCount) { let id = counter - 1n - i; if (skipped && id <= abstain) id--; records.push({kind:'proposals', id:String(id), state:'Unknown', title:''}); }
      else records.push({kind:'votes', id:String(votes - 1n - (i - proposalCount)), state:'Unknown', title:''});
    }
  } else if (p.source === 'gardens') {
    const types = area === 'proposals' ? ['proposal', 'suggestion'] : area === 'votes' ? ['decision'] : ['proposal', 'suggestion', 'decision'];
    const result = await deps.index({ dao: p.dao, network: p.chainId, first: pageSize + 1, skip, types, ...(state ? { statuses: [state] } : {}), orderBy: 'createdAt', orderDirection: 'desc' });
    records = result.data.map(candidate);
    indexBlock = result.indexBlock ?? null;
    indexingErrors = result.indexingErrors === true;
  } else {
    const kinds: Kind[] = area === 'cases' ? ['proposals', 'votes'] : [area];
    records = kinds.flatMap(kind => p.known[kind].map(id => ({ kind, id, state: 'Unknown', title: '' }))).slice(skip, skip + pageSize + 1);
  }
  const pageRecords = records.slice(0, pageSize);
  const items = pageRecords.filter((r): r is Candidate => r !== null && (area === 'cases' || r.kind === area));
  return { items, indexBlock, indexingErrors, hasNext: records.length > pageSize, scanned: pageRecords.length, unknown: pageRecords.length - items.length };
}

function juryBinding(link: Awaited<ReturnType<typeof courtStatus>>) {
  if (link.courtKind !== 'configured-kleros-adapter' || !link.core || !link.arbitrator || !link.coreDispute ||
      !link.dispute || !link.courtId || !link.period || link.state === 'Unknown') return null;
  return { ...link, core: link.core, arbitrator: link.arbitrator, coreDispute: link.coreDispute,
    dispute: link.dispute, courtId: link.courtId, period: link.period };
}

const emptyPage = { rows: [], hasNext: false, scanned: 0, unknown: 0, block: null, indexBlock: null, indexingErrors: false };

async function juryInbox(p: Profile, q: Extract<Query, { op: 'jury-inbox' | 'keeper-cases' }>, deps: Deps) {
  const keeper = q.op === 'keeper-cases';
  if (!p.adapter) return { ...emptyPage, coverage: 'no-adapter' };
  if (p.source === 'none' && !p.verifiedTestDao) return { ...emptyPage, coverage: 'no-list-source' };
  // shortcut: use the bounded governance page, not a global juror index.
  const pinned = p.verifiedTestDao || p.source === 'chain' ? await snapshot(p, deps.client) : undefined;
  // Pass includeResolved when building the Keeper roster so settled assignments stay indexed too.
  const indexedCases = p.subgraph && pinned ? await indexedCaseCandidates(p.subgraph, BigInt(pinned.block), indexAddresses(p), q.page, boundedFetch, BigInt(q.indexFloor || 0), deps.canonical, { includeResolved: keeper }) : null;
  const { items, scanned, unknown: malformed, hasNext, indexBlock, indexingErrors } =
    indexedCases ?? await candidates(p, { op: 'list', area: 'cases', page: q.page }, deps, pinned);
  const snap = pinned ?? (items.length ? await snapshot(p, deps.client) : null);
  let unknown = malformed;
  async function observedAssignment(row: Candidate) {
    if (!snap) return;
    try {
      const link = await courtStatus(p, row, snap.client);
      if (link.state === 'Unknown') throw new QueryFailure('unavailable');
      if (link.state !== 'Active Kleros case' && link.state !== 'Awaiting Agreement resolution' && !(keeper && link.state === 'Resolved')) return;
      const binding = juryBinding(link);
      if (!binding) throw new QueryFailure('unavailable');
      const view = await observeJury(p, snap.client, binding, q.account);
      const { jury } = view;
      if (!jury.seats.length) return;
      if (keeper) {
        // Your cases: every case this wallet holds a seat on, settled ones included.
        const timestamp = await deps.juryClock?.(BigInt(snap.block)).catch(() => undefined);
        const [summary, timing] = await Promise.all([readKeeperCase(snap.client, view), readJuryTiming(snap.client, view, timestamp)]);
        const open = jury.seats.some(seat => !seat.voted);
        const status = summary.settled ? 'settled' : summary.periodIndex === 4 ? 'ready-to-settle' : summary.periodIndex === 3 ? 'appeal'
          : summary.periodIndex === 2 ? !open ? 'ruled' : jury.paused || jury.hiddenVotes || !jury.kitActive ? 'unavailable' : 'ruling-needed'
          : summary.periodIndex === 1 ? 'unavailable' : 'waiting';
        return { ...row, state: link.state, roundId: jury.roundId, period: jury.period, seats: jury.seats, status, totalSeats: jury.totalSeats, votesCast: jury.votesCast,
          deadline: timing.timeThreshold, keeper: summary };
      }
      const outstanding = jury.seats.some(seat => !seat.voted);
      const status = binding.state === 'Awaiting Agreement resolution' ? 'waiting'
        : jury.period === 'appeal' ? 'appeal'
        : jury.period === 'vote' || jury.period === 'commit'
          ? !outstanding ? 'voted'
            : jury.period === 'commit' || jury.paused || jury.hiddenVotes || !jury.kitActive ? 'unsupported' : 'vote-needed'
          : 'waiting';
      return { ...row, state: link.state, roundId: jury.roundId, period: jury.period, seats: jury.seats, status };
    } catch { unknown++; }
  }
  const rows: NonNullable<Awaited<ReturnType<typeof observedAssignment>>>[] = [];
  const seen = new Set<string>();
  const unique = items.filter(row => {
    const key = row.kind + '/' + row.id;
    if (seen.has(key)) { unknown++; return false; }
    seen.add(key);
    return true;
  });
  for (let i = 0; i < unique.length; i += 2) {
    const assignments = await Promise.all(unique.slice(i, i + 2).map(observedAssignment));
    for (const assignment of assignments) if (assignment) rows.push(assignment);
  }
  return { rows, hasNext, scanned, unknown, block: snap?.block ?? null, indexBlock, indexingErrors,
    scope:p.verifiedTestDao || p.source === 'chain' ? 'chain-records' : p.source === 'known-ids' ? 'configured-records' : 'indexed-records', coverage: unknown || indexingErrors ? 'partial' : 'page' };
}

export function reconciledCandidateCount(allocations: readonly bigint[], total: bigint): number | null {
  if (allocations.length > 64 || allocations.some(n => n < 0n) || allocations.reduce((sum,n)=>sum+n,0n) !== total) return null;
  return allocations.filter(n=>n>0n).length;
}

// Count only a complete bounded event history that reconciles to the pinned total.
export function reconciledSupporterCount(events: readonly StakeHistoryLog[], proposalId: bigint, total: bigint): number | null {
  if (events.length > 1000) return null;
  const sorted = [...events].sort((a,b) => a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : a.logIndex - b.logIndex);
  const balances = new Map<string,bigint>();
  for (let i=0;i<sorted.length;i++) {
    const event=sorted[i]!;
    if (event.proposalId !== proposalId || event.amount < 0n || !Number.isSafeInteger(event.logIndex) || event.logIndex < 0 || !/^0x[0-9a-f]{40}$/i.test(event.account) || (i>0 && event.blockNumber === sorted[i-1]!.blockNumber && event.logIndex === sorted[i-1]!.logIndex)) return null;
    const key=event.account.toLowerCase(), amount=(balances.get(key) || 0n)+(event.added ? event.amount : -event.amount);
    if (amount < 0n) return null;
    balances.set(key,amount);
  }
  return [...balances.values()].reduce((sum,n)=>sum+n,0n) === total ? [...balances.values()].filter(n=>n>0n).length : null;
}

const snapshotTokenAbi = parseAbi(['function balanceOfAt(address,uint256) view returns (uint256)']);

function accepted(v: Awaited<ReturnType<typeof readDecisionVote>>['data']) {
  if (!v) return false;
  const yes = BigInt(v.yea), cast = yes + BigInt(v.nay), total = BigInt(v.totalPower), base = 10n ** 18n;
  return cast > 0n && total > 0n && yes * base / cast > BigInt(v.setting.supportRequiredPct) && yes * base / total > BigInt(v.setting.minAcceptQuorumPct);
}

export function decisionEnd(v: NonNullable<Awaited<ReturnType<typeof readDecisionVote>>['data']>, timestamp: bigint) {
  let end = BigInt(v.startDate) + BigInt(v.setting.voteTime) + BigInt(v.pauseDuration) + BigInt(v.quietEndingExtensionDuration);
  const extension = BigInt(v.setting.quietEndingExtension);
  if (timestamp >= end && extension > 0n && (v.quietEndingSnapshotSupport === 'Yea' || v.quietEndingSnapshotSupport === 'Nay')) {
    const initiallyAccepted = v.quietEndingSnapshotSupport === 'Yea';
    const before = initiallyAccepted !== ((BigInt(v.quietEndingExtensionDuration) / extension) % 2n !== 0n);
    if (before !== accepted(v)) end += extension;
  }
  return end.toString();
}

async function decisionView(p: Profile, id: string, account: HexAddress | undefined, snap: Awaited<ReturnType<typeof snapshot>>, deps: Deps, timestamp: bigint, floor=0n) {
  const result = await readDecisionVote({ voteId: id, chainId: p.chainId, ...(account ? { voter: account } : {}) }, { client: snap.client, ...p.contracts });
  if (!result.ok || !result.data) throw new QueryFailure('unavailable');
  const vote = result.data;
  const start = await deps.decisionStart?.(BigInt(id), BigInt(vote.snapshotBlock) + 1n, BigInt(snap.block),floor) ?? null;
  const event = start && keccak256(start.executionScript).toLowerCase() === vote.executionScriptHash.toLowerCase() ? start : null;
  let context: string | null = null, title: string | null = null;
  if (event) { try { const text = hexToString(event.context); if (text.length <= 160 && /^[^\p{C}\p{Zl}\p{Zp}]+$/u.test(text) && !text.includes("://")) title = text; const url = new URL(text); if (['https:', 'http:', 'ipfs:'].includes(url.protocol) && !url.username && !url.password && text.length <= 2048) context = text; } catch { /* Context is not a link. */ } }
  const token = await decisionTokenMetadata(p, snap.client);
  let power: string | null = null;
  if (account && token) { try { power = String(await snap.client.readContract<bigint>({ address: token.address, abi: snapshotTokenAbi, functionName: 'balanceOfAt', args: [account, BigInt(vote.snapshotBlock)] })); } catch { /* Unavailable is not zero. */ } }
  const court = vote.status === 'Paused' ? await courtStatus(p, { kind: 'votes', id }, snap.client) : null;
  let enactedAt: string | null = null;
  if (vote.status === 'Executed' && deps.decisionExecuted) { try { const time = await deps.decisionExecuted(BigInt(id), BigInt(vote.snapshotBlock) + 1n, BigInt(snap.block),floor); enactedAt = time?.toString() ?? null; } catch { /* The historical event may be unavailable. */ } }
  const status = vote.status === 'Executed' ? 'Enacted' : vote.status === 'Cancelled' ? 'Cancelled' : vote.status === 'Paused' ? 'Paused' : vote.status !== 'Normal' ? 'Unknown' : vote.isOpenForVoting ? 'Open' : accepted(vote) ? 'Passed' : 'Rejected';
  return { id, status, title, enactedAt, data: vote, closeAfter: vote.status === 'Paused' ? null : decisionEnd(vote, timestamp), context, creator: event?.creator ?? null, executionScript: event?.executionScript ?? null, power, token, court, block: snap.block };
}

export function query(p: Profile, q: Query, deps: Deps) {
  return logBudget.run({ remaining: maxRequestLogCalls }, () => readQuery(p, q, deps));
}

async function readQuery(p: Profile, q: Query, deps: Deps) {
  const { client } = deps;
  if (q.op === 'decisions' || q.op === 'decision') {
    const snap = await snapshot(p, client);
    const [timestamp, count, listToken] = await Promise.all([
      deps.juryClock?.(BigInt(snap.block)),
      snap.client.readContract<bigint>({ address: decisionVotingAddress(p.contracts.decision), abi: disputableVotingAbi, functionName: 'votesLength', args: [] }),
      q.op === 'decisions' ? decisionTokenMetadata(p, snap.client, p.verifiedTestDao || p.source === 'chain' ? p.honey : undefined) : null
    ]);
    if (timestamp === undefined) throw new QueryFailure('unavailable');
    if (q.op === 'decision') {
      if (BigInt(q.id) >= count) throw new QueryFailure('decision-not-found');
      return decisionView(p, q.id, q.account, snap, deps, timestamp,BigInt(q.indexFloor || 0));
    }
    const offset = BigInt((q.page - 1) * pageSize);
    const ids: string[] = [];
    for (let i = offset; i < count && i < offset + BigInt(pageSize); i++) ids.push(String(count - i - 1n));
    const rows = [];
    for (let i = 0; i < ids.length; i += 4) {
      rows.push(...await Promise.all(ids.slice(i, i + 4).map(id => decisionView(p, id, q.account, snap, deps, timestamp, BigInt(q.indexFloor || 0)))));
    }
    let currentBalance: string | null = null;
    const token = rows[0]?.token ?? listToken;
    if (q.account && token) { try { currentBalance = String(await snap.client.readContract<bigint>({address:token.address,abi:erc20Abi,functionName:'balanceOf',args:[q.account]})); } catch { /* Missing balance is not zero. */ } }
    return { rows, token, currentBalance, block: snap.block, hasNext: offset + BigInt(pageSize) < count, total: count.toString() };
  }
  if (q.op === 'conviction-execute-preview') return previewConvictionExecution(p,q.input,client);
  if (q.op === 'case-actions' || q.op === 'case-action-preview') {
    if (!deps.stake) throw new QueryFailure('case-action-not-ready');
    const result = await queryCaseActions(p,q.input,deps.stake);
    // No jury-draw step is offered unless the pinned randomness code is the trusted code at this quote's block.
    // Missing hash/reader or any mismatch or read failure fails closed to 'unsupported'; other case actions are untouched.
    const draw = 'draw' in result ? result.draw : undefined;
    if (!draw || draw.step === 'unsupported') return result;
    const drawActions = ['pass-phase', 'draw', 'start-voting'];
    if (!await trustedDrawCode(p, deps, result.blockHash)) {
      if ('action' in result && drawActions.includes(result.action)) throw new QueryFailure('case-action-not-ready');
      return { ...result, actions: result.actions.filter(a => !drawActions.includes(a)), draw: { scope: 'court' as const, step: 'unsupported' as const, reason: 'randomness-unpinned' } };
    }
    return result;
  }
  if (q.op === 'identity-flow') {
    if (!deps.stake) throw new QueryFailure('identity-not-ready');
    return identityFlow(p, q.input, deps.stake);
  }
  if (q.op === 'identity') {
    if (!p.identityRegistry || !deps.juryClock) throw new QueryFailure('unavailable');
    const snap = await snapshot({ ...p, checkpoint: undefined }, client);
    const timestamp = await deps.juryClock(BigInt(snap.block));
    if (timestamp === undefined) throw new QueryFailure('unavailable');
    return { identity: await identityStatus(snap.client, p.identityRegistry, q.account, BigInt(snap.block), timestamp), block: snap.block };
  }
  if (q.op === 'appeal') {
    if (!deps.stake) throw new QueryFailure('appeal-not-ready');
    return queryAppealWindow(p, { kind: q.kind, id: q.id }, deps.stake);
  }
  if (q.op === 'escalation' || q.op === 'escalation-preview') {
    if (!deps.stake) throw new QueryFailure('escalation-not-ready');
    return queryEscalation(p, q.input, deps.stake, q.op === 'escalation-preview');
  }
  if (q.op === 'escalation-approval') {
    if (!deps.stake || !p.jurySimulation || (p.chainId !== 31337 && !p.verifiedTestDao)) throw new QueryFailure('escalation-not-ready');
    const quote = await queryEscalation(p,{kind:q.input.kind,id:q.input.id,account:q.input.account},deps.stake);
    if (!quote.approvalReady) throw new QueryFailure('escalation-stale');
    const clear = BigInt(quote.allowanceRaw) !== 0n;
    const pinned = {...client,readContract:<T>(req:ContractReadRequest) => client.readContract<T>({...req,blockNumber:BigInt(quote.block)}),simulateContract:(req:Parameters<ChainClient['simulateContract']>[0]) => client.simulateContract({...req,blockNumber:BigInt(quote.block)})};
    const result = await buildHoneyApprovalPreview({token:p.honey,spender:agreementAddress(p.contracts.agreement),amount:clear ? '0' : formatUnits(BigInt(quote.submitterFeeRaw),18),from:q.input.account,chainId:p.chainId},{client:pinned});
    if (!result.ok || !result.data || result.data.simulation.status !== 'success') throw new QueryFailure('simulation');
    return {...quote,step:clear ? 'clear' : 'approval',tx:{chainId:p.chainId,from:q.input.account,to:result.data.to,data:result.data.data,value:'0'},submitted:false};
  }
  if (q.op === 'evidence' || q.op === 'evidence-preview') {
    if (!deps.stake) throw new QueryFailure('evidence-not-ready');
    return queryPartyEvidence(p, q.input, deps.stake);
  }
  if (q.op === 'challenge-approval') {
    if (!p.jurySimulation || (p.chainId !== 31337 && !p.verifiedTestDao) || !deps.stake) throw new QueryFailure('challenge-not-ready');
    const quote = await queryChallenge(p, { kind: q.input.kind, id: q.input.id, account: q.input.account }, deps.stake);
    if (!quote.approvalReady) throw new QueryFailure('challenge-stale');
    const clear = BigInt(quote.allowanceRaw) !== 0n;
    const pinned = { ...client, readContract: <T>(req: ContractReadRequest) => client.readContract<T>({ ...req, blockNumber: BigInt(quote.block) }), simulateContract: (req: Parameters<ChainClient['simulateContract']>[0]) => client.simulateContract({ ...req, blockNumber: BigInt(quote.block) }) };
    const result = await buildHoneyApprovalPreview({ token: p.honey, spender: quote.agreement, amount: clear ? '0' : formatUnits(BigInt(quote.totalDebitRaw), 18), from: q.input.account, chainId: p.chainId }, { client: pinned });
    if (!result.ok || !result.data || result.data.simulation.status !== 'success') throw new QueryFailure('simulation');
    return { actionId: quote.actionId, totalDebitRaw: quote.totalDebitRaw, challengerCollateralRaw: quote.challengerCollateralRaw, arbitratorFeeRaw: quote.arbitratorFeeRaw, token: quote.token, step: clear ? 'clear' : 'approval', tx: { chainId: result.data.chainId, from: result.data.from, to: result.data.to, data: result.data.data, value: result.data.value } };
  }
  if (q.op === 'challenge' || q.op === 'challenge-preview') {
    if (!deps.stake) throw new QueryFailure('challenge-not-ready');
    return queryChallenge(p, q.input, deps.stake);
  }
  if (q.op === 'decision-execute-preview') return previewDecisionExecution(p, q.input, client);
  if (q.op === 'decision-preview') return previewDecisionVote(p, q.input, client);
  if (q.op === 'conviction-preview') {
    if (!p.jurySimulation || (p.chainId !== 31337 && !p.verifiedTestDao)) throw new QueryFailure('simulation');
    if (await client.getChainId() !== p.chainId) throw new QueryFailure('wrong-chain');
    const snap = await snapshot(p, client);
    const readOnly = snap.client;
    if (BigInt(q.input.id) === 0n) throw new QueryFailure('simulation');
    const proposal = await readConvictionProposal({proposalId:q.input.id,chainId:p.chainId}, readOnly,p.contracts.conviction);
    if (proposal.reservedAbstain && BigInt(q.input.id) !== 1n) throw new QueryFailure('simulation');
    const spender = convictionVotingAddress(p.contracts.conviction);
    const token = await readOnly.readContract<Address>({ address: spender, abi: tokenGetters, functionName: 'stakeToken', args: [] });
    if (token.toLowerCase() !== p.honey.toLowerCase()) throw new QueryFailure('simulation');
    const decimals = await readOnly.readContract<number>({ address: p.honey, abi: erc20Abi, functionName: 'decimals', args: [] });
    if (decimals !== 18) throw new QueryFailure('simulation');
    let support: { accountBeforeRaw: string; accountAfterRaw: string; totalBeforeRaw: string; totalAfterRaw: string; block: string; token: NonNullable<Awaited<ReturnType<typeof tokenMetadata>>> } | null = null;
    try {
      const supportToken = await tokenMetadata(p, readOnly, 'stakeToken');
      if (!supportToken) throw new Error('Missing token metadata.');
      const before = await readProposalVoterStake(readOnly, spender, q.input.id, q.input.account, BigInt(snap.block));
      const delta = parseUnits(q.input.amount, decimals);
      const total = BigInt(proposal.stakedTokens);
      if (before <= total && delta > 0n && (q.input.direction !== 'withdraw' || delta <= before)) support = { accountBeforeRaw: String(before), accountAfterRaw: String(q.input.direction === 'withdraw' ? before - delta : before + delta), totalBeforeRaw: String(total), totalAfterRaw: String(q.input.direction === 'withdraw' ? total - delta : total + delta), block: snap.block, token: supportToken };
    } catch { /* Optional support read. */ }
    const result = await buildProposalTokenPreview({ proposalId: q.input.id, amountHny: q.input.amount, from: q.input.account, chainId: p.chainId }, q.input.direction === 'withdraw' ? 'withdraw' : 'stake', { client: readOnly, ...p.contracts }).catch(() => null);
    if (!result?.ok || !result.data || result.data.simulation.status !== 'success') {
      if (!q.input.direction) {
        const held = await readOnly.readContract<bigint>({address:p.honey,abi:erc20Abi,functionName:'balanceOf',args:[q.input.account]});
        if (held < parseUnits(q.input.amount,decimals)) throw new QueryFailure('support-balance');
      }
      throw new QueryFailure('simulation');
    }
    return { support, step: q.input.direction === 'withdraw' ? 'withdraw' : 'stake', tx: { chainId: result.data.chainId, from: result.data.from, to: result.data.to, data: result.data.data, value: result.data.value }, submitted: false };
  }
  if (q.op === 'stake-allowance') {
    if (!deps.stake) throw new QueryFailure('stake-not-configured');
    return queryStakeAllowance(p, q.input, deps.stake);
  }
  if (q.op === 'jury-inbox' || q.op === 'keeper-cases') return juryInbox(p, q, deps);
  if (q.op === 'keeper') {
    // reopen-api: optional private-only discovery (server sets reopen only for the approved private actor). Fails soft to
    // null on any missing trust; when present, group/standing are read at the SAME block as the reopen discovery.
    let snap = await snapshot(p, client);
    let group = await readKeeperGroup(p, snap.client);
    let reopen = null;
    if (q.reopen && q.account && !group.view.stakingOpen) {
      reopen = await keeperReopen(p, q.account, deps);
      if (reopen && reopen.block !== snap.block) {
        snap = await snapshot({ ...p, checkpoint: reopen.block as never }, client);
        if (String(snap.block) !== reopen.block) throw new QueryFailure('unavailable');
        group = await readKeeperGroup(p, snap.client);
      }
    }
    return { block: snap.block, ...group.view, standing: q.account ? await readKeeperStanding(p, snap.client, group, q.account) : null, ...(q.reopen ? { reopen } : {}) };
  }
  if (q.op === 'keeper-collect-preview' || q.op === 'keeper-queue-preview') {
    if (!deps.stake) throw new QueryFailure('stake-not-configured');
    return queryKeeperAction(p, q.input, deps.stake);
  }
  if (q.op === 'keeper-reopen-preview') {
    // reopen-api: explicit reopen-staking preview; same verified test-dao / fork pinned-RNG trust as discovery, code checked at the quote block hash.
    if (!deps.stake || !reopenProfile(p)) throw new QueryFailure('stake-not-ready');
    const result = await queryKeeperAction(p, { ...q.input, action: 'reopen-staking' }, deps.stake);
    if (!await trustedDrawCode(p, deps, (result as { blockHash: string }).blockHash)) throw new QueryFailure('stake-not-ready');
    return result;
  }
  if (q.op === 'stake' || q.op === 'stake-preview') {
    if (!deps.stake) throw new QueryFailure('stake-not-configured');
    return queryStake(p, q.input, deps.stake);
  }
  if (q.op === 'preview') {
    const v = q.input;
    const snap = await snapshot(p, client);
    const result = await buildAddProposalPreview({ chainId: p.chainId, from: v.from, beneficiary: v.beneficiary,
      title: v.title, link: v.link, requestedAmountHnyOrWxDai: v.amount, stableRequestAmount: v.stable }, { client: snap.client, ...p.contracts });
    if (!result.ok || result.data?.simulation.status !== 'success') throw new QueryFailure('simulation');
    const tx = result.data;
    return { simulation: tx.simulation.status, method: tx.decoded.method, from: tx.from, to: tx.to,
      tx: { chainId: tx.chainId, from: tx.from, to: tx.to, data: tx.data, value: tx.value }, gas: tx.simulation.gasEstimate ?? null, checks: tx.policy.checks.map(c => ({ name: c.name, status: c.status })), block: null };
  }
  if (q.op === 'jury' || q.op === 'jury-preview') {
    if (!p.adapter || !deps.jury) throw new QueryFailure('jury-not-ready');
    const snap = await snapshot(p, client);
    const link = await courtStatus(p, q.input, snap.client);
    const binding = juryBinding(link);
    if (!binding) throw new QueryFailure('jury-not-ready');
    const view = await observeJury(p, snap.client, binding, q.input.account);
    if (q.op === 'jury-preview') return previewBallot(q.input, view, deps.jury, BigInt(snap.block), p.chainId);
    const block = BigInt(snap.block);
    const [evidence, timestamp, summary] = await Promise.all([
      readPartyEvidence(p, deps.jury, binding.arbitrator, BigInt(binding.dispute), block),
      deps.juryClock?.(block).catch(() => undefined),
      readKeeperCase(snap.client, view).catch(() => null),
    ]);
    const [timing, history] = await Promise.all([
      readJuryTiming(snap.client, view, timestamp),
      summary && deps.keeperHistory ? deps.keeperHistory(view, summary, q.input.account, block).catch(() => null) : Promise.resolve(null),
    ]);
    const keeper = summary && history ? { ...summary, dates: history.dates, reasons: history.reasons,
      result: summary.result ? { ...summary.result, ...history.amounts } : null } : summary;
    return { jury: view.jury, evidence, timing, keeper, state: link.state, block: snap.block, observedTimestamp: timestamp?.toString() ?? null, appealDuration: view.timesPerPeriod[3]?.toString() ?? null };
  }
  if (q.op === 'settlement') {
    const snap = await snapshot(p, client);
    const link = await courtStatus(p, q, snap.client);
    return { receipt: await readSettlement(snap.client, link), block: snap.block };
  }
  if (q.op === 'settle-preview') {
    if (!p.jurySimulation || (p.chainId !== 31337 && !p.verifiedTestDao)) throw new QueryFailure('simulation');
    const snap = await snapshot(p, client);
    const result = await buildSettleActionPreview({actionId:q.input.actionId,from:q.input.account,chainId:p.chainId},{client:snap.client, ...p.contracts});
    if (!result.ok || !result.data || result.data.simulation.status !== 'success') throw new QueryFailure('simulation');
    return {actionId:q.input.actionId,tx:{chainId:p.chainId,from:q.input.account,to:result.data.to,data:result.data.data,value:'0'},submitted:false};
  }
  if (q.op === 'retrieve-preview') {
    if (!p.jurySimulation || (p.chainId !== 31337 && !p.verifiedTestDao)) throw new QueryFailure('simulation');
    const snap = await snapshot(p, client);
    const deposit = await readAgreementDeposits(snap.client, agreementAddress(p.contracts.agreement), q.input.account, p.honey, BigInt(snap.block));
    if (await snap.client.readContract<number>({address:p.honey,abi:erc20Abi,functionName:'decimals',args:[]}) !== 18) throw new QueryFailure('simulation');
    const amount = parseUnits(q.input.amount, 18);
    if (amount <= 0n || amount > BigInt(deposit.claimableRaw)) throw new QueryFailure('simulation');
    const intent = buildIntent({kind:'agreement.retrieve',amount:String(amount)}, {});
    const abi = parseAbi(['function unstake(uint256,bytes)']);
    const simulation = await snap.client.simulateContract({account:q.input.account,address:deposit.staking,abi,functionName:'unstake',args:[amount,'0x']});
    if (simulation.status !== 'success') throw new QueryFailure('simulation');
    return {tx:{chainId:p.chainId,from:q.input.account,to:deposit.staking,data:intent.data,value:'0'},submitted:false};
  }
  if (q.op === 'account-proposals') {
    const snap = await snapshot(p, client);
    if(p.subgraph){const indexed=await indexedAccountProposals(p.subgraph,q.account,BigInt(snap.block),{convictionVoting:convictionVotingAddress(p.contracts.conviction),decisionVoting:decisionVotingAddress(p.contracts.decision),agreement:agreementAddress(p.contracts.agreement),honey:p.honey},q.page,boundedFetch,BigInt(q.indexFloor || 0),deps.canonical);if(indexed)return {...indexed,block:snap.block};}
    return readAccountProposalPage(snap.client, convictionVotingAddress(p.contracts.conviction), q.account, BigInt(snap.block), q.page);
  }
  if (q.op === 'action-deposit') {
    const snap = await snapshot(p, client);
    const app = q.kind === 'proposals' ? convictionVotingAddress(p.contracts.conviction) : decisionVotingAddress(p.contracts.decision);
    const actionId = q.kind === 'proposals' ? (await readConvictionProposal({proposalId:q.id,chainId:p.chainId}, snap.client,p.contracts.conviction)).agreementActionId : (await readDecisionVote({voteId:q.id,chainId:p.chainId}, {client:snap.client, ...p.contracts})).data?.actionId;
    if (!actionId || actionId === '0') throw new QueryFailure('unavailable');
    return readActionDeposit(snap.client, agreementAddress(p.contracts.agreement), app, q.id, actionId, q.account, p.honey, BigInt(snap.block));
  }
  if (q.op === 'agreement-deposits') {
    const snap = await snapshot(p, client);
    return readAgreementDeposits(snap.client, agreementAddress(p.contracts.agreement), q.account, p.honey, BigInt(snap.block));
  }
  if (q.op === 'own-challenges') {
    const snap = await snapshot(p, client);
    if (!deps.accountChallenges) throw new QueryFailure('unavailable');
    const agreement = agreementAddress(p.contracts.agreement);
    const head = BigInt(snap.block);
    const read = () => readOwnChallenges(snap.client, agreement, q.account, head,
      (from, to) => deps.accountChallenges!(agreement, from, to, head, BigInt(q.indexFloor || 0)),
      p.subgraph ? { maxSpan: head + 1n, pageSize: head + 1n } : { pageSize: 10000n });
    let result: Awaited<ReturnType<typeof readOwnChallenges>>;
    try { result = await read(); }
    catch {
      // Retry a transient failure at the same pinned block.
      await new Promise(resolve => setTimeout(resolve, 150));
      result = await read();
    }
    return {...result, rows:result.rows.map(row => ({...row, kind:row.app.toLowerCase() === convictionVotingAddress(p.contracts.conviction).toLowerCase() ? 'proposals' : row.app.toLowerCase() === decisionVotingAddress(p.contracts.decision).toLowerCase() ? 'votes' : null}))};
  }
  if (q.op === 'identity-bond' || q.op === 'decision-account') {
    const snap = await snapshot(p, client);
    if (q.op === 'identity-bond') {
      if (!p.identityRegistry) throw new QueryFailure('identity-not-ready');
      return readIdentityBond(snap.client, p.identityRegistry, q.account, p.honey, BigInt(snap.block));
    }
    return readDecisionAccount(snap.client, decisionVotingAddress(p.contracts.decision), q.id, q.account, BigInt(snap.block));
  }
  if (q.op === 'support-summary') {
    const snap = await snapshot(p, client);
    const token = await tokenMetadata(p, snap.client, 'stakeToken');
    if (!token || token.address.toLowerCase() !== p.honey.toLowerCase()) throw new QueryFailure('unavailable');
    const [support, balance] = await Promise.all([
      (p.subgraph
        ? indexedSupport(p.subgraph, q.account, BigInt(snap.block), indexAddresses(p), boundedFetch, BigInt(q.indexFloor || 0), deps.canonical)
        : Promise.resolve(null)
      ).then(indexed => indexed ?? readAccountSupport(snap.client, convictionVotingAddress(p.contracts.conviction), q.account, BigInt(snap.block))),
      readTokenBalance(req => snap.client.readContract<bigint>({ ...req, args: [...req.args] }), token.address, q.account, BigInt(snap.block))
    ]);
    const total = BigInt(support.totalStakeRaw);
    // Status reads share the snapshot block; unreadable proposals are not treated as reusable.
    const proposals = await Promise.all(support.proposals.map(async row => {
      try {
        const proposal = await readConvictionProposal({proposalId:row.proposalId,chainId:p.chainId}, snap.client,p.contracts.conviction);
        return {...row, status:proposal.status};
      } catch { return {...row, status:'Unknown'}; }
    }));
    return { ...support, proposals, walletBalanceRaw: String(balance), unallocatedRaw: balance >= total ? String(balance - total) : null, token, block: snap.block };
  }
  if (q.op === 'wallet-balance') {
    const snap = await snapshot(p, client);
    const [balance, symbol, decimals] = await Promise.all([
      readTokenBalance(req => snap.client.readContract<bigint>({ ...req, args: [...req.args] }), p.honey, q.account, BigInt(snap.block)),
      snap.client.readContract<string>({ address: p.honey, abi: erc20Abi, functionName: 'symbol', args: [] }),
      snap.client.readContract<number>({ address: p.honey, abi: erc20Abi, functionName: 'decimals', args: [] })
    ]);
    if (!/^[a-zA-Z0-9._-]{1,16}$/.test(symbol) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new QueryFailure('unavailable');
    return { balanceRaw: String(balance), token: { address: p.honey, symbol, decimals }, block: snap.block };
  }
  if (q.op === 'detail') {
    const snap = await snapshot(p, client);
    const eventPromise = q.kind === 'proposals' && deps.proposalMetadata ? deps.proposalMetadata(BigInt(q.id),BigInt(snap.block),BigInt(q.indexFloor || 0)).catch(()=>null) : Promise.resolve(null);
    let data: Awaited<ReturnType<typeof appDetail>>;
    try { data = await appDetail(p, q.kind, q.id, snap.client); }
    catch (error) {
      // The deployed getter computes the threshold and reverts for an over-limit request.
      if (q.kind !== 'proposals' || !String(error).includes('CV_AMOUNT_OVER_MAX_RATIO')) throw error;
      const event = await eventPromise;
      if (!event || event.amount <= 0n) throw error;
      const requested = await tokenMetadata(p, snap.client,event.stable ? 'stableToken' : 'requestToken');
      return {kind:q.kind,id:q.id,block:snap.block,creationOnly:true,
        metadata:{title:event.title,link:event.link,createdAt:event.createdAt},creator:event.submitter,tokens:{requested},
        court:{state:'Unknown'},data:{requestedAmount:String(event.amount),beneficiary:event.beneficiary,
          stableRequestAmount:event.stable,submitter:event.submitter,agreementActionId:String(event.actionId)}};
    }
    const courtPromise = courtStatus(p, q, snap.client);
    const proposalData=q.kind === 'proposals' && 'beneficiary' in data ? data : null;
    const isProposal=proposalData!==null;
    const tokenPromise=proposalData ? Promise.all([tokenMetadata(p, snap.client,proposalData.stableRequestAmount ? 'stableToken' : 'requestToken'),tokenMetadata(p, snap.client,'stakeToken'),tokenMetadata(p, snap.client,'requestToken')]) : Promise.resolve(null);
    const parametersPromise=isProposal ? readConvictionParameters(snap.client,convictionVotingAddress(p.contracts.conviction),BigInt(snap.block)).catch(()=>null) : Promise.resolve(null);
    const stakePromise=isProposal && q.account ? readProposalVoterStake(snap.client,convictionVotingAddress(p.contracts.conviction),q.id,q.account,BigInt(snap.block)).then(String).catch(()=>null) : Promise.resolve(null);
    const historyPromise = (async()=>{
      if(!isProposal || !q.account) return null;
      if (deps.stakeHistoryEvents) try {
        const head = BigInt(snap.block);
        return await readStakeHistory(snap.client, convictionVotingAddress(p.contracts.conviction), q.id, q.account,
          head, (from, to) => deps.stakeHistoryEvents!(convictionVotingAddress(p.contracts.conviction), BigInt(q.id),
            from, to, head, BigInt(q.indexFloor || 0)), { maxSpan: head + 1n, pageSize: head + 1n });
      } catch { /* Omit incomplete history. */ }
      return null;
    })();
    const supporterCountPromise = (async () => {
      if (!proposalData) return null;
      let supporterCount: number | null = null;
      if (deps.stakeCountEvents) try {
        const start = await snap.client.readContract<bigint>({address:convictionVotingAddress(p.contracts.conviction),abi:convictionVotingAbi,functionName:'getInitializationBlock',args:[],blockNumber:BigInt(snap.block)});
        if (p.subgraph && start <= BigInt(snap.block)) {
          const head = BigInt(snap.block);
          const id = BigInt(q.id);
          const addresses = indexAddresses(p);
          const events = await indexedRange(start, head,
            request => indexedSupportHistory(p.subgraph!, id, start, head, head, addresses, request, BigInt(q.indexFloor || 0), deps.canonical),
            (from, to) => deps.stakeCountEvents!(addresses.convictionVoting, id, from, to));

          if (events) {
            const candidates = [...new Map(events.map(event => [event.account.toLowerCase(),event.account])).values()];
            if (candidates.length <= 64) {
              const allocations = await Promise.all(candidates.map(address => readProposalVoterStake(snap.client,convictionVotingAddress(p.contracts.conviction),q.id,address,BigInt(snap.block))));
              supporterCount = reconciledCandidateCount(allocations,BigInt(proposalData.stakedTokens));
            }
            return supporterCount;
          }
        }
        if (supporterCount === null && start <= BigInt(snap.block) && BigInt(snap.block)-start < 200n) {
          const events = await deps.stakeCountEvents(convictionVotingAddress(p.contracts.conviction),BigInt(q.id),start,BigInt(snap.block));
          if (events.every(event => event.blockNumber >= start && event.blockNumber <= BigInt(snap.block))) supporterCount = reconciledSupporterCount(events,BigInt(q.id),BigInt(proposalData.stakedTokens));
        }
      } catch { /* An incomplete history must not become a member count. */ }
      return supporterCount;
    })();
    const court = await courtPromise;
    let challengeOpenedAt: string | null = null;
    let challenger = court.challenger ?? null;
    if ('agreement' in court && court.agreement && court.actionId && court.challenge && p.evidenceFromBlock !== undefined && deps.challengeEvents && deps.juryClock) {
      try {
        const actionId = BigInt(court.actionId), challengeId = BigInt(court.challenge), agreement = court.agreement;
        const first = BigInt(p.evidenceFromBlock), head = BigInt(snap.block);
        const events = await deps.challengeEvents(agreement, actionId, challengeId, first, head, BigInt(q.indexFloor || 0));
        const opened = events.length === 1 ? events[0]!.blockNumber : null;
        if (opened !== null && opened >= first && opened <= head) {
          challengeOpenedAt = await readChallengeOpened(async () => events, async block => {
            // ActionChallenged identifies the record, not the sender. Read the challenger
            // from that Agreement record at the event block, including for relayed calls.
            const [timestamp, record] = await Promise.all([
              deps.juryClock!(block),
              deps.client.readContract<readonly [bigint, Address]>({ address: agreement, abi: agreementAbi, functionName: 'getChallenge', args: [challengeId], blockNumber: block }).catch(() => null),
            ]);
            if (record && record[0] === actionId && record[1].toLowerCase() === challenger?.toLowerCase()) challenger = record[1];
            if (timestamp === undefined) throw new Error('Missing block timestamp.');
            return timestamp;
          }, actionId, challengeId, opened, opened);
        }
      } catch { /* An optional bounded event lookup may be unavailable. */ }
    }
    if (q.kind === 'proposals' && 'beneficiary' in data) {
      let metadata: {title:string;link:string;createdAt?:string} | null = null;
      let creator = data.submitter;
      const event = await eventPromise;
      if (event && event.submitter.toLowerCase() === data.submitter.toLowerCase() && event.amount === BigInt(data.requestedAmount) && event.stable === data.stableRequestAmount && event.beneficiary.toLowerCase() === data.beneficiary.toLowerCase() && event.actionId === BigInt(data.agreementActionId)) {
        creator = event.submitter;
        metadata = {title:event.title,link:event.link,...(event.createdAt ? {createdAt:event.createdAt} : {})};
      }
      const [requested,support,pool] = (await tokenPromise)!;
      let beneficiaryBalanceRaw:string | null = null;
      if (requested && !/^0x0{40}$/i.test(data.beneficiary)) {
        try { beneficiaryBalanceRaw = String(await readTokenBalance(req => snap.client.readContract<bigint>({ ...req, args: [...req.args] }), requested.address, data.beneficiary, BigInt(snap.block))); }
        catch { /* A missing balance must not be displayed as zero. */ }
      }
      const convictionParameters = await parametersPromise;
      const supporterCount = await supporterCountPromise;
      const accountStakeRaw = await stakePromise;
      const accountStakeHistory = await historyPromise;
      const display = proposalConvictionDisplay(data, convictionParameters, snap.block, accountStakeHistory, data.status === 'Paused' || court.challengeState === 'Disputed');
      return {kind:q.kind,id:q.id,app:convictionVotingAddress(p.contracts.conviction),data,court:{...court,challenger},block:snap.block,metadata,creator,beneficiaryBalanceRaw,convictionParameters,accountStakeRaw,accountStakeHistory,display,supporterCount,challengeOpenedAt,tokens:{requested,support,pool}};
    }
    return {kind:q.kind,id:q.id,app:decisionVotingAddress(p.contracts.decision),data,court:{...court,challenger},block:snap.block,challengeOpenedAt,tokens:{voting:await decisionTokenMetadata(p, snap.client)}};
  }
  if (q.area === 'cases' && !p.adapter) return { ...emptyPage, coverage: 'no-adapter' };
  if (p.source === 'none' && !p.verifiedTestDao) return { ...emptyPage, coverage: 'no-list-source' };
  const pinned = p.verifiedTestDao || p.source === 'chain' ? await snapshot(p, client) : undefined;
  const indexedCases = q.area === 'cases' && p.subgraph && pinned ? await indexedCaseCandidates(p.subgraph, BigInt(pinned.block), indexAddresses(p), q.page, boundedFetch, BigInt(q.indexFloor || 0), deps.canonical, { includeResolved: Boolean(q.includeResolved) }) : null;
  const { items, hasNext, scanned, indexBlock, indexingErrors, unknown: malformed } = indexedCases ?? await candidates(p, q, deps, pinned);
  const needsRpc = q.area === 'cases' || p.source === 'known-ids';
  const snap = pinned ?? (needsRpc && items.length ? await snapshot(p, client) : null);
  const area = q.area;
  async function observe(row: Candidate) {
    if (!snap) return row;
    if (area === 'cases') {
      const court = await courtStatus(p, row, snap.client);
      return { ...row, state: court.state, court };
    }
    if (area === 'proposals' && indexBlock && row.state !== 'Unknown') return row;
    try {
      const detail = await appDetail(p, row.kind, row.id, snap.client);
      return { ...row, state: detail.status };
    } catch { return { ...row, state: 'Unknown' }; }
  }
  const observed = [];
  for (let i = 0; i < items.length; i += 4) {
    observed.push(...await Promise.all(items.slice(i, i + 4).map(observe)));
  }
  const unknown = malformed + observed.filter(row => row.state.startsWith('Unknown')).length;
  const rows = q.area === 'cases' ? observed.filter(row =>
    ['Active Kleros case', 'Awaiting Agreement resolution', 'Unknown'].includes(row.state) || q.includeResolved && row.state === 'Resolved') : observed;
  return { rows, hasNext, scanned, unknown, indexBlock, indexingErrors, block: snap?.block ?? null,
    coverage: unknown || indexingErrors ? 'partial' : 'page' };
}
