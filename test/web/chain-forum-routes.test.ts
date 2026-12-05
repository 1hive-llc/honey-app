import { syntheticDeployment, syntheticAddresses } from './approved-fixture.js';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { expect, it } from 'vitest';
import { webServer, listen } from '../../src/web/server.js';
import { ContentStore } from '../../src/web/content-store.js';
import { profile } from './fixture.js';

it('accepts chain-verified writes at the forum text limit and hides moderated and deleted content from reads', async () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-chain-forum-'));
  const user=privateKeyToAccount(generatePrivateKey());
  const rpc=createServer(async (req,res)=>{let raw=''; for await (const chunk of req) raw+=chunk; const q=JSON.parse(raw);
    const result=q.method==='eth_chainId'?'0x7a69':q.method==='eth_getBlockByNumber'?{number:'0x2a',timestamp:'0x'+Math.floor(Date.now()/1000).toString(16),hash:'0x'+'11'.repeat(32),parentHash:'0x'+'22'.repeat(32),transactions:[]}:q.method==='eth_call'?'0x'+'0'.repeat(63)+'1':null;
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:q.id,result}));
  });
  await new Promise<void>(resolve=>rpc.listen(0,'127.0.0.1',resolve));
  const rpcUrl=`http://127.0.0.1:${(rpc.address() as {port:number}).port}`;
  const binding = syntheticDeployment(rpcUrl);
  const legacyStore = new ContentStore(join(dir, 'chain-100-' + syntheticAddresses.registry.toLowerCase()), 'empty');
  for (const [index,title] of ['Welcome','Recent thread','Older conversation'].entries()) {
    legacyStore.state.social.posts.push({id:crypto.randomUUID(),title,topic:'governance',author:user.address,
      pinned:index===0,createdAt:index===2?10:100,kind:'self',body:title,votes:0,voted:false,
      replies:index===2?[{id:crypto.randomUUID(),parent:null,text:'Latest activity',createdAt:200,author:user.address}]:[],
      revisions:[{hash:'synthetic',when:'Earlier',content:title}]});
  }
  legacyStore.state.social.posts[0]!.link={type:'wiki',label:'Community guide',href:'#/wiki/community-guide'};
  legacyStore.state.profiles[user.address.toLowerCase()] = {displayName:'Avery',bio:''};
  const agentToken = 'a1'.repeat(32);
  legacyStore.state.links.push({
    id:crypto.randomUUID(), human:user.address, agent:syntheticAddresses.registry, scopes:['post'],
    expiry:Math.floor(Date.now()/1000)+600, nonce:'synthetic',
    tokenHash:createHash('sha256').update(agentToken).digest('hex'), revoked:false,
  });
  legacyStore.save();
  const unverified = new Set<string>();
  const currentStanding = {attested:(address:string)=>!unverified.has(address.toLowerCase()),standing:()=> 'good' as const};
  const server=webServer(profile,async()=>({}),'fixture',20000,{...binding,run:async()=>({})},{dataDir:dir,standing:currentStanding});
  const previous=process.env.HONEY_APP_MODERATORS; process.env.HONEY_APP_MODERATORS=user.address;
  try {
    const base=await listen(server,0);
    const request=async(path:string,body?:object,cookie?:string,authorization?:string)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'x-honey-read':'1','x-honey-network':'deployment',...(body?{'content-type':'application/json',origin:base}:{}),...(cookie?{cookie}:{}),...(authorization?{authorization}:{})},...(body?{body:JSON.stringify(body)}:{})}); return {r,data:await r.json() as any};};
    const legacy=await request('/api/forum');
    expect(legacy.data.rows.map((p:{title:string})=>p.title)).toEqual(['Welcome','Older conversation','Recent thread']);
    expect(legacy.data.rows[0].topic).toBe('governance');
    expect(legacy.data.topicCounts.governance).toBe(3);
    expect((await request('/api/forum?section=governance')).data.error.message).toBe('Invalid request. Check the fields and try again.');
    const c=await request('/api/auth/challenge',{address:user.address});
    const login=await request('/api/auth/sign-in',{nonce:c.data.nonce,signature:await user.signMessage({message:c.data.message})});
    const cookie=login.r.headers.get('set-cookie')!;
    const author = privateKeyToAccount(generatePrivateKey());
    const challenge = await request('/api/auth/challenge',{address:author.address});
    const signed = await request('/api/auth/sign-in',{nonce:challenge.data.nonce,signature:await author.signMessage({message:challenge.data.message})});
    const authorCookie = signed.r.headers.get('set-cookie')!;
    const longBody = '庭'.repeat(20_000);
    const postInput = {account:author.address,title:'Neighborhood garden',body:longBody};
    const postRefusal = 'Send only a title (1–200 characters) and body (1–20000 characters), without secrets.';
    const draftRefusal = 'Enter a title of 1–160 characters and a description of 1–20000 characters without secrets.';
    const saveDraft = (input:object, session?:string) => request('/api/write/proposal-post',input,session);
    expect((await saveDraft(postInput)).data.error.message).toBe('Connect your wallet to save a proposal post.');
    expect((await saveDraft({...postInput,body:''},authorCookie)).data.error.message).toBe(draftRefusal);
    expect((await saveDraft({...postInput,body:longBody+'庭'},authorCookie)).data.error.message).toBe(draftRefusal);
    expect((await saveDraft({...postInput,account:'0x'+'12'.repeat(20)},authorCookie)).data.error.message).toBe('Connect the proposal account to continue.');
    const saved = (await saveDraft(postInput,authorCookie)).data;
    expect(saved.url).toBe(base + '/#/forum/post/' + saved.id);
    expect((await saveDraft(postInput,authorCookie)).data).toEqual(saved);
    expect((await request('/api/proposal-draft',undefined,authorCookie)).data.draft.body).toBe(postInput.body);
    expect((await request('/api/proposal-draft')).data.draft).toBeNull();
    expect((await request('/api/forum?post='+saved.id)).data.rows).toEqual([]);
    const funding = {amount:'1.25',beneficiary:author.address,stable:false};
    expect((await saveDraft({...postInput,funding},authorCookie)).data.id).toBe(saved.id);
    expect((await request('/api/proposal-draft',undefined,authorCookie)).data.draft.funding).toEqual(funding);
    const invalidRecipient = await request('/api/preview/proposal-create',{from:author.address,title:'Grant',link:saved.url,amount:'1',stable:false,beneficiary:'0x'+'0'.repeat(40)});
    expect(invalidRecipient.r.status).toBe(400);
    expect(invalidRecipient.data.error.message).toContain('valid wallet addresses');
    for (const extra of [{topic:'governance'}, {pinned:true}]) {
      const refused=await request('/api/write/post',{...extra,title:'Title',body:'Text'},cookie);
      expect(refused.data.error.message).toBe(postRefusal);
    }
    const post = {title:'Title',body:longBody};
    const tooLong = await request('/api/write/post',{...post,body:longBody+'庭'},cookie);
    expect(tooLong.r.status).toBe(403);
    expect(tooLong.data.error.message).toBe(postRefusal);
    const created = await request('/api/write/post',post,cookie);
    expect(created.r.status).toBe(200);
    expect(created.data.body).toBe(longBody);
    expect((await request(`/api/forum?post=${created.data.id}`)).data.rows[0].body).toBe(longBody);
    const voter = privateKeyToAccount(generatePrivateKey());
    const voterChallenge = await request('/api/auth/challenge',{address:voter.address});
    const voterLogin = await request('/api/auth/sign-in',{nonce:voterChallenge.data.nonce,signature:await voter.signMessage({message:voterChallenge.data.message})});
    const voterCookie = voterLogin.r.headers.get('set-cookie')!;
    unverified.add(author.address.toLowerCase());
    expect((await request('/api/write/vote',{id:created.data.id,direction:'up'},authorCookie)).r.status).toBe(200);
    const verifiedVote = await request('/api/write/vote',{id:created.data.id,direction:'up'},voterCookie);
    expect(verifiedVote.r.status).toBe(200); expect(verifiedVote.data.votes).toBe(4);
    let voting = (await request(`/api/forum?post=${created.data.id}`,undefined,authorCookie)).data;
    expect(voting.voteVerified).toBe(false);
    expect(voting.rows[0]).toMatchObject({votes:4,voteBreakdown:{score:4,verified:1,others:1},voteState:'up'});
    unverified.delete(author.address.toLowerCase());
    voting = (await request(`/api/forum?post=${created.data.id}`,undefined,authorCookie)).data;
    expect(voting.rows[0]).toMatchObject({votes:6,voteBreakdown:{score:6,verified:2,others:0}});
    expect((await request('/api/write/vote',{id:created.data.id,direction:'up'},authorCookie)).r.status).toBe(200);
    expect((await request(`/api/forum?post=${created.data.id}`)).data.rows[0].votes).toBe(3);
    const reply = {id:created.data.id,text:'r'.repeat(20_000),parent:null};
    expect((await request('/api/write/reply',{...reply,text:reply.text+'r'},cookie)).r.status).toBe(400);
    const postedReply = await request('/api/write/reply',reply,cookie);
    expect(postedReply.r.status).toBe(200);
    expect(postedReply.data.text).toBe(reply.text);
    for(let i=1;i<21;i++) expect((await request('/api/write/reply',{...reply,text:`Reply ${i}`},i === 20 ? cookie : authorCookie)).r.status).toBe(200);
    const section=await request('/api/forum?page=1'); expect(section.data.rows).toHaveLength(4); expect(section.data.rows[0].topic).toBe("governance"); expect(section.data.rows[0].body).toBe(''); expect(section.data.rows[0].replies).toEqual([]);
    const replies=await request(`/api/forum?post=${created.data.id}&replyPage=2`); expect(replies.data.rows[0].replies).toHaveLength(1); expect(replies.data.rows[0].authorName).toBe('Avery'); expect(replies.data.rows[0].replies[0].authorName).toBe('Avery');

    const text = 'Edited '.repeat(2857) + '!';
    for (const replyId of [null,postedReply.data.id]) {
      const edit = {id:created.data.id,replyId,baseRevision:1,text};
      expect((await request('/api/write/edit-post',{...edit,text:text+'!'},cookie)).r.status).toBe(400);
      const accepted = await request('/api/write/edit-post',edit,cookie);
      expect(accepted.r.status).toBe(200);
      expect(replyId ? accepted.data.text : accepted.data.body).toBe(text);
    }
    const stale=await request('/api/write/edit-post',{id:created.data.id,replyId:null,baseRevision:1,text:'Stale'},cookie); expect(stale.data.error.message).toContain('Reload');
    const hidden=await request('/api/write/hide-post',{id:created.data.id,replyId:null},cookie); expect(hidden.r.status).toBe(200);
    const list=await request('/api/forum?page=1'); expect(list.data.rows[1].body).toBe(''); expect(list.data.rows[1].title).toBe('Hidden by moderator'); expect(list.data.rows[1].revisions).toEqual([]);
    const social=await request('/api/social'); expect(JSON.stringify(social.data)).not.toContain(longBody); expect(JSON.stringify(social.data)).not.toContain('Edited');
    const initialWiki=await request('/api/community-wiki'); expect(initialWiki.data.pages).toEqual([]);
    const draft = { data: { text: 'Synthetic community notes.' } };
    expect((await request('/api/community-wiki')).data.pages).toEqual([]);
    const madePage=await request('/api/write/page-create',{slug:'community-guide',topic:'governance',title:'Community guide',text:draft.data.text},cookie); expect(madePage.r.status).toBe(200);
    const wiki=await request('/api/community-wiki?slug=community-guide');
    expect(wiki.data.talk).toEqual({id:legacy.data.rows[0].id,replyCount:0});
    const editPage=await request('/api/write/page-edit',{slug:'community-guide',baseRevision:1,text:'Updated guide',summary:'Update'},cookie); expect(editPage.r.status).toBe(200);
    const stalePage=await request('/api/write/page-edit',{slug:'community-guide',baseRevision:1,text:'Stale',summary:'Update'},cookie); expect(stalePage.data.error.message).toContain('Reload');
    const reverted=await request('/api/write/page-revert',{slug:'community-guide',baseRevision:2,revision:1},cookie); expect(reverted.data.revisions.at(-1).text).toBe(draft.data.text);
    const duplicate=await request('/api/write/page-create',{slug:'community-guide',topic:'governance',title:'Replace',text:'No'},cookie); expect(duplicate.data.error.message).toContain('already exists');
    const readPage=await request('/api/community-wiki?slug=community-guide'); expect(readPage.data.page.revisions).toHaveLength(3);

    for(const url of ['javascript:alert(1)','ftp://example.com/file','https://user:pass@example.com/']) {
      const refused=await request('/api/write/post',{title:'External',url,body:''},authorCookie); expect(refused.r.status).toBe(403);
    }
    const external=await request('/api/write/post',{title:'External',url:'https://example.com/article'},authorCookie);
    expect(external.r.status).toBe(200); expect(external.data.kind).toBe('link'); expect(external.data.url).toBe('https://example.com/article');
    const externalRead=await request(`/api/forum?post=${external.data.id}`);expect(externalRead.data.rows[0].url).toBe('https://example.com/article');
    const link = {title:'External with notes',url:'https://example.com/article',body:longBody};
    const refusedLink = await request('/api/write/post',{...link,body:longBody+'庭'},authorCookie);
    expect(refusedLink.r.status).toBe(403);
    expect(refusedLink.data.error.message).toBe('Enter a title and a valid HTTP or HTTPS URL without credentials or secrets. Optional text can be up to 20000 characters.');
    expect((await request('/api/write/post',link,authorCookie)).data.body).toBe(longBody);

    const agentDraft = {title:'Agent draft',body:longBody};
    const draftRequest = (body:object) => request('/api/write/draft',body,undefined,`Bearer ${agentToken}`);
    expect((await draftRequest({...agentDraft,body:longBody+'庭'})).data.error.message).toBe(postRefusal);
    const drafted = await draftRequest(agentDraft);
    expect(drafted.r.status).toBe(200);
    expect(drafted.data.body).toBe(longBody);
    const published = await request('/api/write/publish-draft',{id:drafted.data.id},cookie);
    expect(published.r.status).toBe(200);
    expect(published.data.body).toBe(longBody);


  } finally {if(previous===undefined) delete process.env.HONEY_APP_MODERATORS; else process.env.HONEY_APP_MODERATORS=previous; await new Promise<void>(resolve=>server.close(()=>resolve())); await new Promise<void>(resolve=>rpc.close(()=>resolve())); rmSync(dir,{recursive:true,force:true});}
});
