import type { TxPreview } from '@1hive/honey-sdk/onehive/schemas';

// Synthetic values only; these are not deployed topic-standing contracts.
export const topics = {
  governance: { name: 'Governance', rulesText: 'Describe how 1Hive works today. Figures describing on-chain settings should match the live value and say where to check it. Explain removals in the edit summary. No promotion, personal attacks or private information.', depositRaw: '25000000000000000000', responseDays: 3, pauseDays: 30, returnDays: 7, disputesFeeRaw: '15000000000000000000' },
  grants: { name: 'Grants', rulesText: 'Posts about grants should say what is being asked for and who benefits. No promotion, personal attacks or private information, and figures quoted from a proposal should match it.', depositRaw: '1000000000000000000', responseDays: 3, pauseDays: 30, returnDays: 7, disputesFeeRaw: '15000000000000000000' },
  tools: { name: 'Tools', rulesText: 'Be constructive and respect privacy. Explain the work and its effects on the community.', depositRaw: '1000000000000000000', responseDays: 3, pauseDays: 30, returnDays: 7, disputesFeeRaw: '15000000000000000000' },
  contributions: { name: 'Contributions', rulesText: 'Be constructive and respect privacy. Explain the work and its effects on the community.', depositRaw: '1000000000000000000', responseDays: 3, pauseDays: 30, returnDays: 7, disputesFeeRaw: '15000000000000000000' },
  community: { name: 'Community', rulesText: 'Be constructive and respect privacy. Explain the work and its effects on the community.', depositRaw: '1000000000000000000', responseDays: 3, pauseDays: 30, returnDays: 7, disputesFeeRaw: '15000000000000000000' },
  disputes: { name: 'Disputes', rulesText: 'Treat participants fairly and protect private information. Explain evidence clearly.', depositRaw: '1000000000000000000', responseDays: 3, pauseDays: 30, returnDays: 7, disputesFeeRaw: '15000000000000000000' },
  honey: { name: 'Honey', rulesText: 'Be constructive and respect privacy. Explain the work and its effects on the community.', depositRaw: '1000000000000000000', responseDays: 3, pauseDays: 30, returnDays: 7, disputesFeeRaw: '15000000000000000000' },
} as const;
export type TopicId = keyof typeof topics;
export type Standing = 'none' | 'good' | 'paused' | 'removed';
export const humanityDepositRaw = '10000000000000000000';
export const wikiToken = { symbol: 'HNY', decimals: 18 } as const;
export const participants = {
  'kestrel.eth': { humanityDepositRaw, standing: { governance: 'good', grants: 'paused', honey: 'none', tools: 'none', contributions: 'none', community: 'none', disputes: 'none' } },
  'meadow.eth': { humanityDepositRaw: '0', standing: { governance: 'none', grants: 'none', honey: 'none', tools: 'none', contributions: 'none', community: 'none', disputes: 'none' } },
  'wren.eth': { humanityDepositRaw, standing: { governance: 'good', grants: 'good', honey: 'none', tools: 'none', contributions: 'none', community: 'none', disputes: 'good' } },
  'lark.eth': { humanityDepositRaw, standing: { governance: 'good', grants: 'good', honey: 'none', tools: 'none', contributions: 'none', community: 'none', disputes: 'none' } },
  'finch.eth': { humanityDepositRaw, standing: { governance: 'paused', grants: 'paused', honey: 'none', tools: 'none', contributions: 'none', community: 'none', disputes: 'none' } },
  'sparrow.eth': { humanityDepositRaw, standing: { governance: 'none', grants: 'none', honey: 'none', tools: 'none', contributions: 'none', community: 'none', disputes: 'none' } },
  'robin.eth': { humanityDepositRaw, standing: { governance: 'removed', grants: 'removed', honey: 'none', tools: 'none', contributions: 'none', community: 'none', disputes: 'none' } },
} as const satisfies Record<string, { humanityDepositRaw: string; standing: Record<TopicId, Standing> }>;
export function canEdit(standing: Standing): boolean { return standing === 'good'; }

type FixturePreview = TxPreview & { fixtureOnly: true; submitted: false };
function preview(method: string, args: Record<string, unknown>, summary: string): FixturePreview {
  return {
    fixtureOnly: true, submitted: false, chainId: 31337,
    to: '0x0000000000000000000000000000000000000000', value: '0', data: '0x',
    decoded: { contractName: 'Fixture only — no contract', method, args, humanSummary: summary },
    simulation: { status: 'not-run' },
    policy: { risk: 'high', requiresConfirmation: true, confirmationPhrase: '', checks: [{ name: 'Fixture only', status: 'fail', detail: 'No topic-standing contract exists; this shape cannot be submitted.' }] },
  };
}
export function buildJoin(topic: TopicId): FixturePreview {
  const config = topics[topic];
  return preview('joinTopic', { topic, depositRaw: config.depositRaw, token: wikiToken }, `Agree to ${config.name} rules and lock deposit`);
}
export function buildStandingChallenge(topic: TopicId, participant: string, contributions: string[], outcome: 'pause' | 'remove', reason: string, actor: keyof typeof participants = 'wren.eth'): FixturePreview {
  if (!Object.hasOwn(topics, topic) || !Object.hasOwn(participants, actor) || !canEdit(participants[actor].standing[topic]) || !Object.hasOwn(participants, participant) || participant === actor || !canEdit(participants[participant as keyof typeof participants].standing[topic]) || contributions.length === 0 || !reason.trim() || !['pause', 'remove'].includes(outcome)) throw new Error('Invalid fixture challenge');
  const config = topics[topic];
  return preview('challengeStanding', { topic, participant, contributions, outcome, reason, collateralRaw: config.depositRaw, disputesFeeRaw: config.disputesFeeRaw, token: wikiToken, responseDays: config.responseDays, pauseDays: config.pauseDays }, `Challenge standing in ${config.name}`);
}

export const rules = topics.governance.rulesText;
export const contributions = [
  { id: 'forum-r4', title: 'Q1 pollinator grants · hidden reply', detail: 'Forum reply · hidden by a moderator' },
  { id: 'rev-24', title: 'Common pool · “limits update”', detail: 'Edit · 4 days ago · +38 −212 · no summary' },
  { id: 'rev-26', title: 'Common pool · “fix”', detail: 'Edit · 3 days ago · +41 −209 · no summary' },
  { id: 'rev-41', title: 'Conviction voting · “simplify”', detail: 'Edit · 2 days ago · +12 −530 · no summary' },
];
export function createWikiFixture() {
  let sections = [
    { id: 'introduction', title: 'Introduction', text: 'The common pool is the shared HNY treasury that funds proposals. Anyone can propose spending from it; the community decides with conviction voting.' },
    { id: 'funds', title: 'Where the funds come from', text: 'The pool receives a share of new HNY each block and any donations sent to its address. It can only pay out through a proposal that passes, so no person or agent holds its keys.' },
    { id: 'limits', title: 'Spending limits', text: 'A single proposal can request at most 25% of the pool.\n\nRequests above this need a governance vote.\n\nLarger requests need to be split into stages, each with its own proposal, so the community can check progress before the next stage is funded.' },
    { id: 'checking', title: 'Checking the numbers', text: 'Every limit on this page is a setting of the conviction voting contract on Gnosis. Your agent can read the live value for you, or you can look it up in an explorer.' },
  ];
  const navigation = [
    { name: 'Start here', tone: 'amber', items: [] },
    { name: 'Honey', tone: 'amber', items: ['Why Honey?', 'HNY and the common pool'] },
    { name: 'Governance', tone: 'violet', items: ['Common pool', 'Conviction voting', 'Decisions', 'Improvement proposals', 'Covenant'] },
    { name: 'Disputes', tone: 'rose', items: ['How a dispute works', 'Staking for disputes', 'Appeals'] },
    { name: 'Participation', tone: 'blue', items: [] }, { name: 'Contributions', tone: 'green', items: [] }, { name: 'Agents', tone: 'green', items: [] },
  ];
  const talk = ['Can we clarify where the spending limit is set?', 'The contract setting is the best source.', 'Please include a link in the next edit.', 'Agreed; the history should explain the change.'];
  const watching: Record<keyof typeof participants, boolean> = { 'kestrel.eth': true, 'meadow.eth': true, 'wren.eth': true, 'lark.eth': true, 'finch.eth': true, 'sparrow.eth': true, 'robin.eth': true };
  const revisions = [{ revision: 27, sections: structuredClone(sections) }];
  const history = [{ revision: 27, author: 'lark.eth', summary: 'Spending limit: link the contract setting', when: '2 hours ago', minor: false, added: 214, removed: 31 }, { revision: 26, author: 'lark.eth', summary: 'Undo: unexplained removal', when: '3 days ago', minor: false, added: 402, removed: 0 }];
  return {
    read() { return { topics, participants, rules, contributions, page: { title: 'Common pool', topic: 'governance', sections, history, revisions, talk, watching }, navigation, tokens: { hny: wikiToken }, draftPoolRaw: '412000000000000000000000', currentParticipant: 'wren.eth' }; },
    publish(actor: keyof typeof participants, edits: { id: string; text: string }[], summary: string, minor: boolean, watch: boolean) {
      if (!canEdit(participants[actor].standing.governance)) throw new Error('Not in good standing');
      if (!summary.trim() || !edits.length || new Set(edits.map(e => e.id)).size !== edits.length || edits.some(e => !sections.some(s => s.id === e.id) || !e.text.trim())) throw new Error('Invalid edit');
      let added = 0, removed = 0;
      for (const edit of edits) {
        const before = sections.find(s => s.id === edit.id)!.text, after = edit.text;
        let start = 0, end = 0;
        while (start < before.length && start < after.length && before[start] === after[start]) start++;
        while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
        added += after.length - start - end; removed += before.length - start - end;
      }
      sections = sections.map(s => ({ ...s, text: edits.find(e => e.id === s.id)?.text ?? s.text }));
      const revision = history[0]!.revision + 1;
      watching[actor] = watch;
      history.unshift({ revision, author: actor, summary: summary.trim(), when: 'Just now', minor, added, removed });
      revisions.unshift({ revision, sections: structuredClone(sections) });
      return this.read().page;
    },
  };
}
