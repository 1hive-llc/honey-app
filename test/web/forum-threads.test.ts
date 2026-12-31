import { mkdtempSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { AgentLinks } from '../../src/web/agent-links.js';
import { ContentWrites } from '../../src/web/content-writes.js';
import { ContentStore } from '../../src/web/content-store.js';
import { observeForumThreads } from '../../src/web/forum-threads.js';

it('keeps one persisted discussion per observed item and reuses a member proposal post', () => {
  const dir = mkdtempSync(join(scratchRoot(), 'honey-forum-threads-'));
  try {
    const store = new ContentStore(dir,'empty');
    const id = '11111111-1111-4111-8111-111111111111';
    const author = '0x1111111111111111111111111111111111111111';
    const challenger = '0x2222222222222222222222222222222222222222';
    const creator = '0x3333333333333333333333333333333333333333';
    const proposal = {op:'detail', kind:'proposals', id:'21'} as const;
    const observed = {
      data:{submitter:author}, metadata:{title:'A garden',link:`http://localhost/#/forum/post/${id}`},
      court:{challengeState:'Disputed',challenger}, challengeOpenedAt:'2026-01-01T00:00:00.000Z',
    };
    store.state.proposalDrafts = [{id,author,title:'A garden',body:'Meet near the gate.'}];
    observeForumThreads(store,proposal,observed);
    expect(store.state.social.posts.map(post => post.link?.href)).toEqual(['#/case/21']);
    delete store.state.proposalDrafts;
    store.state.social.posts.push({id,author,kind:'self',title:'A garden',body:'Meet near the gate.',votes:0,voted:false,replies:[],revisions:[]});
    observeForumThreads(store,proposal,observed);
    observeForumThreads(store,proposal,observed);
    const archived = store.state.social.posts.find(post => post.link?.type === 'dispute')!;
    archived.author = 'Protocol';
    archived.replies.push({id,author,text:'Preserved reply',parent:null});
    observeForumThreads(store,proposal,observed);
    const decision = {id:'3',creator,title:'Change the deposit',data:{startDate:'1700000000'}};
    observeForumThreads(store,{op:'decision',id:'3'},{...decision, creator:null});
    expect(store.state.social.posts).toHaveLength(2);
    observeForumThreads(store,{op:'decisions',page:1},{rows:[decision]});
    observeForumThreads(store,{op:'decision',id:'3'},decision);
    const posts = new ContentStore(dir,'empty').state.social.posts;
    expect(posts.map(post => post.link?.href)).toEqual(['#/decisions/3','#/case/21','#/proposal/21']);
    expect(posts.map(post => post.author)).toEqual([creator,challenger,author]);
    expect(posts[1]).toMatchObject({id:archived.id,replies:[{text:'Preserved reply'}]});
    expect(posts[2]).toMatchObject({id,author,body:'Meet near the gate.'});
    const standing = {attested:() => true, standing:() => 'good' as const};
    const writes = new ContentWrites(store,new AgentLinks(store,standing),standing,{});
    const voter = {human:author,author,agent:false} as const;
    const discussion = writes.post(voter,undefined,'A discussion','A body');
    for (const post of [...posts,discussion]) {
      expect(writes.vote(voter,post.id,'up')).toMatchObject({votes:1,voteState:'up'});
      expect(writes.vote(voter,post.id,'down')).toMatchObject({votes:-1,voteState:'down'});
    }
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

it('attaches a proposal to the submitter’s sponsored agent post and does not let another account hijack it', () => {
  const dir = mkdtempSync(join(scratchRoot(), 'honey-forum-threads-'));
  try {
    const store = new ContentStore(dir, 'empty');
    const postId = '22222222-2222-4222-8222-222222222222';
    const otherPostId = '33333333-3333-4333-8333-333333333333';
    const human = '0x1111111111111111111111111111111111111111';
    const agent = '0x2222222222222222222222222222222222222222';
    const other = '0x3333333333333333333333333333333333333333';
    store.state.social.posts.push(
      { id: postId, author: agent, agent: true, sponsor: human, kind: 'self', title: 'Agent pitch', body: 'Original agent body.', votes: 0, voted: false, replies: [], revisions: [] },
      { id: otherPostId, author: agent, agent: true, sponsor: human, kind: 'self', title: 'Another agent pitch', body: 'Keep separate.', votes: 0, voted: false, replies: [], revisions: [] },
    );

    observeForumThreads(store, { op: 'detail', kind: 'proposals', id: '9' }, {
      data: { submitter: human },
      metadata: { title: 'Agent pitch', link: `https://preview.example/#/forum/post/${postId}` },
      court: {},
    });
    const saved = new ContentStore(dir, 'empty').state.social.posts;
    expect(saved.filter(p => p.link?.href === '#/proposal/9')).toHaveLength(1);
    expect(saved.find(p => p.id === postId)).toMatchObject({
      author: agent,
      agent: true,
      sponsor: human,
      body: 'Original agent body.',
      link: { type: 'proposal', href: '#/proposal/9', label: 'Proposal #9' },
    });

    observeForumThreads(store, { op: 'detail', kind: 'proposals', id: '10' }, {
      data: { submitter: other },
      metadata: { title: 'Attempted hijack', link: `https://preview.example/#/forum/post/${otherPostId}` },
      court: {},
    });
    const afterHijack = new ContentStore(dir, 'empty').state.social.posts;
    expect(afterHijack.find(p => p.id === otherPostId)?.link).toBeUndefined();
    expect(afterHijack.find(p => p.link?.href === '#/proposal/10')?.author).toBe(other);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
