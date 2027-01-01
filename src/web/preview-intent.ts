import { parseUnits, stringToHex } from "viem";
import type { Query } from "./queries.js";

const raw = (amount: string) => parseUnits(amount, 18).toString();
export function intentFor(q: Query, data: any): { intent: unknown; fundingIntent?: unknown } {
  switch (q.op) {
    case 'settle-preview': return {intent:{kind:'agreement.settle',actionId:q.input.actionId}};
    case 'retrieve-preview': return { intent: {kind:'agreement.retrieve', amount:raw(q.input.amount)} };
    case 'decision-preview': return { intent: q.input.principal ? { kind: 'decision.voteRepresentative', voteId:q.input.id, supports:q.input.supports, principal:q.input.principal } : { kind: 'decision.vote', voteId: q.input.id, supports: q.input.supports } };
    case 'decision-execute-preview': return { intent: { kind: 'decision.execute', voteId: q.input.id, executionScript: q.input.executionScript } };
    case 'conviction-execute-preview': return { intent: { kind: 'conviction.execute', proposalId: q.input.id } };
    case 'conviction-preview': {
      if (q.input.direction === 'withdraw') return { intent: { kind: 'conviction.withdraw', proposalId: q.input.id, amount: raw(q.input.amount) } };
      return {intent:{kind:'conviction.stake',proposalId:q.input.id,amount:raw(q.input.amount)}};
    }
    case 'preview': {
      const funding = BigInt(raw(q.input.amount)) === 0n ? {kind:'conviction.addSignalingProposal',title:q.input.title,link:stringToHex(q.input.link)} : { kind: 'conviction.addProposal', title: q.input.title, link: stringToHex(q.input.link), amount: raw(q.input.amount), stable: q.input.stable, beneficiary: q.input.beneficiary };
      if (data.nextIntent) return {intent:data.nextIntent,...(data.nextIntent.kind === funding.kind ? {} : {fundingIntent:funding})};
      return { intent: funding };
    }
    case 'challenge-preview': return { intent: { kind: 'agreement.challenge', actionId: data.actionId, offer: data.settlementOfferRaw, finished: false, context: stringToHex(q.input.context.trim()) } };
    case 'challenge-approval': return { intent: { kind: 'token.approve', funding: 'agreement.collateral', amount: data.step === 'clear' ? '0' : data.totalDebitRaw }, fundingIntent: { kind: 'agreement.challenge', actionId: data.actionId, offer: raw(q.input.offerHny), finished: false, context: stringToHex(q.input.context.trim()) } };
    case 'escalation-approval': return {intent:{kind:'token.approve',funding:'agreement.collateral',amount:data.step === 'clear' ? '0' : data.submitterFeeRaw},fundingIntent:{kind:'agreement.dispute',actionId:data.actionId,finished:false}};
    case 'escalation-preview': return { intent: { kind: 'agreement.dispute', actionId: data.actionId, finished: false } };
    case 'evidence-preview': return { intent: { kind: 'agreement.evidence', actionId: data.actionId, disputeId: data.disputeId, evidence: stringToHex(q.input.reference), finished: false } };
    case 'jury-preview': return { intent: { kind: 'keeper.ballot', disputeId: data.coreId, roundId: q.input.roundId, voteIds: q.input.voteIds, choice: ({ refuse: '0', challenger: '1', submitter: '2' })[q.input.choice], salt: '0', justification: q.input.justification } };
    case 'stake-preview': return { intent: { kind: 'keeper.stake', courtId: data.courtId, target: data.targetStakeRaw } };
    case 'keeper-collect-preview': return { intent: { kind: 'keeper.collect', account: q.input.account, amount: data.collectRaw } };
    case 'keeper-queue-preview': return { intent: { kind: 'keeper.applyQueued', iterations: data.iterations } };
    // Distinct court-scope reopen-staking intent (drawing -> staking), only when the reviewed preview says exactly 2 -> 0.
    case 'keeper-reopen-preview': {
      if (data?.intent?.kind !== 'court.passPhase' || data.intent.phase !== '2' || data.phase?.from !== '2' || data.phase?.to !== '0') throw new Error('Reopen-staking preview is not the reviewed court step.');
      return { intent: { kind: 'court.passPhase', phase: '2' } };
    }
    case 'stake-allowance': {
      if (!q.input.target) throw new Error('Keeper approval requires its stake target.');
      return { intent: { kind: 'token.approve', funding: 'keeper.stake', amount: data.approvalRaw }, fundingIntent: { kind: 'keeper.stake', courtId: data.courtId, target: raw(q.input.target) } };
    }
    case 'case-action-preview': {
      const x = q.input.action;
      if (x === 'resolve') return { intent: { kind: 'agreement.resolve', actionId: data.actionId, disputeId: data.localId } };
      // Jury draw: the global SortitionModule phase step is not tied to this case; draw/start-voting carry the case linkage the signing check re-verifies.
      if (x === 'pass-phase') { const phase = String(data.draw?.phase); if (phase !== '0' && phase !== '1') throw new Error('Case pass-phase is staking or generating only.'); return { intent: { kind: 'court.passPhase', phase } }; }
      if (x === 'draw') return { intent: { kind: 'case.draw', actionId: data.actionId, coreId: data.coreId, iterations: data.draw?.iterations } };
      if (x === 'start-voting') return { intent: { kind: 'case.startVoting', actionId: data.actionId, coreId: data.coreId } };
      if (x === 'settle-rewards') return { intent: { kind: 'case.settleRewards', coreId: data.coreId, round: '0', iterations: '7' } };
      return { intent: { kind: x === 'deliver-ruling' ? 'case.deliverRuling' : x === 'open-appeal' ? 'case.openAppeal' : 'case.closeAppeal', coreId: data.coreId } };
    }
    case 'identity-flow': {
      const input = q.input;
      switch (input.action) {
        case 'approve': return { intent: { kind: 'token.approve', funding: 'identity.deposit', amount: input.amount }, fundingIntent: { kind: 'identity.deposit', amount: input.fundingAmount } };
        case 'fund-fee': return { intent: { kind: 'identity.fundFee', amount: input.amount } };
        case 'deposit': return { intent: { kind: 'identity.deposit', amount: input.amount } };
        case 'approve-manager': return { intent: { kind: 'identity.approveManager', amount: input.amount } };
        case 'approve-and-apply': return { intent: { kind: 'identity.approveAndApply', amount: input.amount, evidenceHash: input.evidenceHash } };
        case 'deposit-and-apply': return { intent: { kind: 'identity.depositAndApply', evidenceHash: input.evidenceHash } };
        case 'approve-registry': return { intent: { kind: 'token.approve', funding: 'identity.depositAndApply', amount: input.amount }, fundingIntent: { kind: 'identity.depositAndApply', evidenceHash: input.evidenceHash } };
        case 'apply': return { intent: { kind: 'identity.apply', evidenceHash: input.evidenceHash } };
        case 'challenge-member': return { intent: { kind: 'identity.challengeMember', member: input.member, evidenceHash: input.evidenceHash } };
        case 'challenge-application': return { intent: { kind: 'identity.challengeApplication', id: input.id, evidenceHash: input.evidenceHash } };
        case 'defend-application': return { intent: { kind: 'identity.defendApplication', id: input.id, evidenceHash: input.evidenceHash } };
        case 'defend-member': return { intent: { kind: 'identity.defendMember', id: input.id, evidenceHash: input.evidenceHash } };
        case 'finalize': return { intent: { kind: 'identity.finalize', id: input.id } };
        case 'default-application': return { intent: { kind: 'identity.defaultApplication', id: input.id } };
        case 'default-member': return { intent: { kind: 'identity.defaultMember', id: input.id } };
        case 'resolve-application': return { intent: { kind: 'identity.resolveApplication', id: input.id } };
        case 'resolve-member': return { intent: { kind: 'identity.resolveMember', id: input.id } };
        default: throw new Error('Identity action is missing.');
      }
    }
    default: throw new Error('This transaction has no supported intent.');
  }
}
