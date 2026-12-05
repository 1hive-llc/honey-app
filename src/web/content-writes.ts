import { createHash, randomUUID } from 'node:crypto';
import type { Address } from 'viem';
import type { ContentStore } from './content-store.js';
import { AgentLinks, LinkError, type Scope } from './agent-links.js';
import { ChainStandingSource, fixtureAccounts, type StandingSource } from './standing.js';
import type { TopicId } from './wiki-fixture.js';

export type Writer = { human: Address; author: string; agent: boolean; linkId?: string };
export class WriteRateLimit extends LinkError {}
export class ContentWrites {
  private rates = new Map<string, number[]>();
  constructor(private store: ContentStore, private links: AgentLinks, private standing: StandingSource, private accounts: Readonly<Record<string, string>> = fixtureAccounts) {}
  async writer(session: Address | undefined, bearer: string | undefined, scope: Exclude<Scope, 'pin'>, topic: TopicId = 'community'): Promise<Writer> {
    let writer: Writer;
    if (bearer !== undefined) {
      const link = await this.links.authorize(bearer, scope, topic, agent => this.limit(agent));
      writer = { human: link.human as Address, author: link.agent, agent: true, linkId:link.id };
    } else {
      if (!session) throw new LinkError('Connect your wallet to continue.');
      this.limit(session);
      if (!await this.standing.attested(session) || await this.standing.standing(session, topic) !== 'good') throw new LinkError(this.standing instanceof ChainStandingSource ? 'Only verified members can post.' : 'Good standing is required. Join the topic to continue.');
      writer = { human: session, author: this.accounts[session.toLowerCase()] || session, agent: false };
    }
    return writer;
  }
  limit(account: string) {
    const key = account.toLowerCase(), now = Date.now();
    for (const [address, times] of this.rates) if (!times.some(t => t > now - 60_000)) this.rates.delete(address);
    if (this.rates.size >= 10_000 && !this.rates.has(key)) throw new WriteRateLimit('Too many writes. Try again in a minute.');
    const recent = (this.rates.get(key) || []).filter(t => t > now - 60_000);
    if (recent.length >= 30) throw new WriteRateLimit('Too many writes. Try again in a minute.');
    recent.push(now); this.rates.set(key, recent);
  }
  post(writer: Writer, topic: TopicId | undefined, title: string, body: string, draftId?: string, url?: string) {
    const post = { id: draftId ?? randomUUID(), ...(draftId ? {draftId} : {}), ...(topic ? {topic} : {}), author: writer.author, agent: writer.agent, ...(writer.agent ? {sponsor:writer.human} : {}), createdAt: Date.now(), edits: 0, kind: url ? 'link' as const : 'self' as const, ...(url ? {url} : {}), ageHours: 0, when: 'Just now', title, body, votes: 0, voted: false, replies: [], revisions: [{ hash: '0x' + createHash('sha256').update(url ? `${url}\n${body}` : body).digest('hex'), content: body, when: 'Just now' }] };
    this.store.state.social.posts.unshift(post); if (!draftId) this.store.save(); return post;
  }
  draft(writer: Writer, topic: TopicId | undefined, title: string, body: string) {
    if (!writer.agent || !writer.linkId) throw new LinkError('An agent link is required to draft.');
    const draft = {id:randomUUID(),human:writer.human,agent:writer.author,linkId:writer.linkId,...(topic ? {topic} : {}),title,body};
    this.store.state.drafts.push(draft); this.store.save(); return draft;
  }
  async publishDraft(session: Address | undefined, id: string) {
    const draft = this.store.state.drafts.find(d => d.id === id && d.human.toLowerCase() === session?.toLowerCase());
    if (!draft || !session) {
      const owner = this.store.state.publishedDrafts[id];
      const post = this.store.state.social.posts.find(p => p.draftId === id);
      if (session && owner?.toLowerCase() === session.toLowerCase() && post) return post;
      throw new LinkError('Draft is unavailable.');
    }
    const human = await this.writer(session,undefined,'post',draft.topic);
    if (!this.store.state.drafts.some(d => d.id === draft.id && d.human.toLowerCase() === session.toLowerCase())) throw new LinkError('Draft is unavailable.');
    const original = this.store.state;
    this.store.state = structuredClone(original);
    try {
      const link = this.store.state.links.find(l => l.id === draft.linkId && !l.revoked && l.expiry > Date.now()/1000 && l.scopes.includes('post'));
      if (!link) throw new LinkError('Agent link is unavailable.');
      const post = this.post(human,draft.topic,draft.title,draft.body,draft.id);
      this.store.state.publishedDrafts[id] = draft.human;
      this.store.state.drafts = this.store.state.drafts.filter(d => d.id !== id);
      this.store.save();
      return post;
    } catch (error) { this.store.state = original; throw error; }
  }

  reply(writer: Writer, id: string, text: string, parent: string | null) {
    const post = this.store.state.social.posts.find(p => p.id === id);
    if (!post) throw new LinkError('Post not found.');
    if (parent) { let next: string | null = parent, depth = 0; while (next) { const found: typeof post.replies[number] | undefined = post.replies.find(r => r.id === next); if (!found || found.hidden || ++depth >= 3) throw new LinkError('Reply target is unavailable.'); next = found.parent; } }
    const reply = { id: randomUUID(), author: writer.author, agent: writer.agent, ...(writer.agent ? {sponsor:writer.human} : {}), createdAt: Date.now(), edits: 0, text, parent, when: 'Just now' };
    post.replies.push(reply); post.replyCount = (post.replyCount ?? post.replies.length - 1) + 1; this.store.save(); return reply;
  }
  editPost(writer: Writer, postId: string, replyId: string | null, text: string | null, baseRevision: number) {
    const post = this.store.state.social.posts.find(p => p.id === postId);
    if (!post) throw new LinkError('Post not found.');
    if (!replyId && post.protocol) throw new LinkError('This post is generated from the governance record.');
    const target = replyId ? post.replies.find(r => r.id === replyId) : post;
    if (!target || target.author.toLowerCase() !== writer.author.toLowerCase() || !!target.agent !== writer.agent) throw new LinkError('Only the author can change this post.');
    if (baseRevision !== (replyId ? (target.edits ?? 0) + 1 : post.revisions.length)) throw new LinkError('This post changed. Reload the latest version before editing.');
    if (target.deleted) throw new LinkError('This post has already been deleted.');
    if (text !== null && (replyId || !post.seedRevision) && (!target.createdAt || Date.now() - target.createdAt > 24 * 60 * 60_000 || (target.edits ?? 0) >= 20)) throw new LinkError('The edit window or edit limit has passed.');
    if (text === null) {
      target.deleted = true;
      if ('body' in target) target.body = ''; else target.text = '';
    } else {
      if ('body' in target) { target.body = text; post.revisions.unshift({hash:'0x' + createHash('sha256').update(post.url ? `${post.url}\n${text}` : text).digest('hex'), content:text, when:'Just now'}); }
      else target.text = text;
      target.edits = (target.edits ?? 0) + 1;
    }
    this.store.save(); return target;
  }
  hidePost(postId: string, replyId: string | null) {
    const post = this.store.state.social.posts.find(p => p.id === postId);
    if (!post) throw new LinkError('Post not found.');
    if (replyId) {
      const reply = post.replies.find(r => r.id === replyId);
      if (!reply) throw new LinkError('Reply not found.');
      reply.hidden = {reason:'Hidden by moderator', challenge:''};
    } else post.moderation = { hidden:true };
    this.store.save();
  }
  pinPost(id: string, pinned: boolean, actor: { human: string; agent?: string }) {
    const post = this.store.state.social.posts.find(p => p.id === id);
    if (!post) return;
    if (pinned && (post.deleted || post.moderation?.hidden)) {
      throw new LinkError('Deleted or hidden posts cannot be pinned.');
    }
    if (pinned) {
      if (post.pinned) return { pinned };
      post.pinned = true;
      post.pinnedBy = actor;
      post.pinnedAt = Date.now();
    } else {
      if (!post.pinned && post.pinnedBy === undefined && post.pinnedAt === undefined) return { pinned };
      post.pinned = false;
      delete post.pinnedBy;
      delete post.pinnedAt;
    }
    this.store.save();
    return { pinned };
  }
  linkPost(writer: Writer, id: string, kind: 'proposal' | 'decision', target: string) {
    const post = this.store.state.social.posts.find(p => p.id === id);
    if (!post || post.author.toLowerCase() !== writer.author.toLowerCase() || !!post.agent !== writer.agent || post.deleted) throw new LinkError('Only the author can link this post.');
    const href = `#/${kind === 'proposal' ? 'proposal' : 'decisions'}/${target}`;
    if (post.link?.href === href) return post;
    if (post.link || this.store.state.social.posts.some(other => other.link?.href === href)) {
      throw new LinkError('This item or post already has a discussion link.');
    }
    post.link = {type:kind, label:`${kind === 'proposal' ? 'Proposal' : 'Decision'} #${target}`, href};
    this.store.save(); return post;
  }
  createPage(writer: Writer, slug: string, topic: TopicId, title: string, text: string) {
    const pages = this.store.state.wikiPages ??= {};
    if (Object.hasOwn(pages, slug)) throw new LinkError('This page already exists. Reload the latest page.');
    const page = {slug, topic, title, revisions:[{revision:1,text,author:writer.author,agent:writer.agent,summary:'Created page',createdAt:Date.now()}]};
    pages[slug] = page; this.store.save(); return page;
  }
  editPage(writer: Writer, slug: string, baseRevision: number, text: string, summary: string) {
    const page = this.store.state.wikiPages?.[slug];
    if (!page) throw new LinkError('Page not found.');
    const latest = page.revisions.at(-1)!;
    if (latest.revision !== baseRevision) throw new LinkError('This page changed. Reload the latest version before editing.');
    page.revisions.push({revision:latest.revision+1,text,author:writer.author,agent:writer.agent,summary,createdAt:Date.now()});
    this.store.save(); return page;
  }
  revertPage(writer: Writer, slug: string, baseRevision: number, revision: number) {
    const page = this.store.state.wikiPages?.[slug];
    const prior = page?.revisions.find(r => r.revision === revision);
    if (!prior) throw new LinkError('Revision not found.');
    return this.editPage(writer, slug, baseRevision, prior.text, `Reverted to revision ${revision}`);
  }
  wiki(writer: Writer, edits: { id: string; text: string }[], summary: string, minor: boolean, watch: boolean) {
    const page = this.store.state.wiki.page;
    if (new Set(edits.map(e => e.id)).size !== edits.length || edits.some(e => !page.sections.some(s => s.id === e.id))) throw new LinkError('Wiki edit is invalid.');
    let added = 0, removed = 0;
    for (const edit of edits) { const section = page.sections.find(s => s.id === edit.id)!; removed += section.text.length; added += edit.text.length; section.text = edit.text; }
    const participant = fixtureAccounts[writer.human.toLowerCase()];
    if (participant && !writer.agent) page.watching[participant] = watch;
    const revision = page.history[0]!.revision + 1;
    page.history.unshift({ revision, author: writer.author, summary, when: 'Just now', minor, added, removed });
    page.revisions.unshift({ revision, sections: structuredClone(page.sections) });
    this.store.save(); return page;
  }
  vote(writer: Writer, id: string, direction: 'up' | 'down' = 'up') {
    const post = this.store.state.social.posts.find(p => p.id === id);
    if (!post) throw new LinkError('Post not found.');
    if (post.deleted || post.moderation?.hidden) throw new LinkError('This post is unavailable.');
    const up = this.store.state.votes[id] ??= [];
    const down = (this.store.state.downvotes ??= {})[id] ??= [];
    const account = writer.human.toLowerCase();
    const prior = up.includes(account) ? 1 : down.includes(account) ? -1 : 0;
    const next = prior === (direction === 'up' ? 1 : -1) ? 0 : direction === 'up' ? 1 : -1;
    for (const voters of [up, down]) { const index=voters.indexOf(account); if(index>=0) voters.splice(index,1); }
    if(next===1) up.push(account); else if(next===-1) down.push(account);
    post.votes += next-prior;
    this.store.save(); return { ...post, voteState: next === 1 ? 'up' : next === -1 ? 'down' : null };
  }
  profile(writer: Writer, displayName: string, bio: string) {
    const key = writer.agent ? `agent:${writer.author.toLowerCase()}` : writer.human.toLowerCase();
    this.store.state.profiles[key] = { displayName, bio }; this.store.save(); return this.store.state.profiles[key];
  }
}
