import { createHash, randomUUID } from 'node:crypto';
import type { ContentStore } from './content-store.js';
import type { Query } from './queries.js';

type Link = NonNullable<ContentStore['state']['social']['posts'][number]['link']>;
type Observation = {
  id?: unknown;
  kind?: unknown;
  state?: string;
  title?: string | null;
  creator?: string | null;
  metadata?: {title?: string; link?: string; createdAt?: string} | null;
  data?: {startDate?: string; title?: string; reservedAbstain?: boolean; submitter?: string};
  court?: {state?: string; challengeState?: string; challenger?: string | null};
  challengeOpenedAt?: string | null;
  rows?: Observation[];
};

const proposalPost = /^#\/forum\/post\/([0-9a-f-]{36})$/i;
const seconds = (value: unknown) => /^\d+$/.test(String(value)) ? Number(value) * 1000 : undefined;

function attach(store: ContentStore, link: Link, title: string, opened?: number, postLink?: string | null, submitter?: string | null): boolean {
  if (!submitter || !/^0x[0-9a-f]{40}$/i.test(submitter) || /^0x0{40}$/i.test(submitter)) return false;
  const state = store.state;
  const posts = state.social.posts;
  const prior = posts.find(post => post.link?.href === link.href);
  let linkedId: string | undefined;
  if (postLink) {
    try { linkedId = proposalPost.exec(new URL(postLink).hash)?.[1]?.toLowerCase(); }
    catch { /* Proposal metadata is optional. */ }
  }
  const memberPost = linkedId && submitter && posts.find(post => post.id === linkedId && !post.link && (
    (post.author.toLowerCase() === submitter.toLowerCase() && !post.agent) ||
    (post.agent === true && typeof post.sponsor === 'string' && post.sponsor.toLowerCase() === submitter.toLowerCase())
  ));
  if (prior) {
    if (prior.author.toLowerCase() === submitter.toLowerCase()) return false;
    prior.author = submitter;
    // A previously linked discussion remains intact, but its governance author comes from the chain.
    prior.protocol = true;
    return true;
  }
  if (memberPost) { memberPost.link = link; return true; }
  // The receipt route publishes the member's draft. A chain read may arrive first.
  if (linkedId && submitter && state.proposalDrafts?.some(draft => draft.id === linkedId && draft.author.toLowerCase() === submitter.toLowerCase())) return false;

  const body = link.type === 'dispute' ? 'A member challenged this item. See the evidence in the dispute record.'
    : link.type === 'decision' ? 'Voting opened on this decision.' : 'This proposal was submitted on-chain.';
  const createdAt = opened && Number.isFinite(new Date(opened).getTime()) ? opened : Date.now();
  posts.unshift({
    id: randomUUID(), author: submitter, protocol: true, kind: 'self', title, body,
    createdAt, votes: 0, voted: false, replies: [], link,
    revisions: [{hash: '0x' + createHash('sha256').update(body).digest('hex'), when: new Date(createdAt).toISOString(), content: body}],
  });
  return true;
}

// Only confirmed reads from the bound DAO can publish governance openers.
export function observeForumThreads(store: ContentStore, query: Query, data: unknown) {
  if (!data || typeof data !== 'object') return;
  const view = data as Observation;
  let changed = false;
  const decision = (row: Observation) => {
    if (!/^\d+$/.test(String(row.id))) return;
    const label = `Decision #${row.id}`;
    changed = attach(store, {type:'decision', href:`#/decisions/${row.id}`, label}, row.title || label, seconds(row.data?.startDate), null, row.creator) || changed;
  };
  const dispute = (row: Observation, id: string, kind: string) => {
    if (!['Disputed','Accepted','Rejected','Voided'].includes(row.court?.challengeState || '')) return;
    const label = `Dispute for ${kind === 'votes' ? 'decision' : 'proposal'} #${id}`;
    const title = row.metadata?.title || row.title || row.data?.title;
    changed = attach(store, {type:'dispute', href:`#/${kind === 'votes' ? 'decision-case' : 'case'}/${id}`, label},
      title ? `Should “${title}” stand?` : label, row.challengeOpenedAt ? Date.parse(row.challengeOpenedAt) : undefined, null, row.court?.challenger) || changed;
  };
  if (query.op === 'decision') decision(view);
  if (query.op === 'decisions' && Array.isArray(view.rows)) view.rows.forEach(decision);
  if (query.op === 'detail') {
    if (query.kind === 'proposals' && query.id !== '1' && view.data && !view.data.reservedAbstain) {
      const label = `Proposal #${query.id}`;
      changed = attach(store, {type:'proposal', href:`#/proposal/${query.id}`, label}, view.metadata?.title || view.data.title || label,
        seconds(view.metadata?.createdAt), view.metadata?.link, view.creator || view.data.submitter) || changed;
    }
    dispute(view, query.id, query.kind);
  }
  if (changed) store.save();
}
