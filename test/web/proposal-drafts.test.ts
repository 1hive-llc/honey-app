import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { expect, it, vi } from 'vitest';
import { ContentStore } from '../../src/web/content-store.js';
import { AgentLinks, linkDomain, linkTypes } from '../../src/web/agent-links.js';
import { ContentWrites } from '../../src/web/content-writes.js';
import type { StandingSource } from '../../src/web/standing.js';
it('allows an authorized agent to draft and only its human in good standing to publish once', async () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-draft-'));
  try {
    const human=privateKeyToAccount(generatePrivateKey()), other=privateKeyToAccount(generatePrivateKey()), agent=privateKeyToAccount(generatePrivateKey());
    let good=true; const standing:StandingSource={attested:a=>a.toLowerCase()===human.address.toLowerCase(),standing:()=>good?'good':'paused'};
    const store=new ContentStore(dir), links=new AgentLinks(store,standing), writes=new ContentWrites(store,links,standing);
    const input={human:human.address,agent:agent.address,scopes:['post'] as ('post')[],expiry:Math.floor(Date.now()/1000)+60,nonce:`0x${'12'.repeat(32)}` as const};
    const signature=await human.signTypedData({domain:linkDomain,types:linkTypes,primaryType:'AgentLink',message:{...input,expiry:BigInt(input.expiry)}});
    const {token}=await links.create(human.address,input,signature);
    const draft=writes.draft(await writes.writer(undefined,token,'post','governance'),'governance','Draft title','Draft body');
    expect(store.state.social.posts.some(p=>p.title===draft.title)).toBe(false);
    await expect(writes.publishDraft(other.address,draft.id)).rejects.toThrow('Draft is unavailable.');
    good=false; await expect(writes.publishDraft(human.address,draft.id)).rejects.toThrow('Good standing'); good=true;
    const same=writes.draft(await writes.writer(undefined,token,'post','governance'),'governance','Draft title','Draft body');
    const post=await writes.publishDraft(human.address,draft.id);
    expect(JSON.parse(readFileSync(store.path, 'utf8')).drafts).toHaveLength(1);
    expect((await writes.publishDraft(human.address,same.id)).id).not.toBe(post.id);
    expect(post).toMatchObject({title:'Draft title',author:human.address,agent:false});
    expect((await writes.publishDraft(human.address,draft.id)).id).toBe(post.id);
    const restarted = new ContentStore(dir);
    expect((await new ContentWrites(restarted,new AgentLinks(restarted,standing),standing).publishDraft(human.address,draft.id)).id).toBe(post.id);
    await expect(writes.publishDraft(other.address,draft.id)).rejects.toThrow('Draft is unavailable.');
    const humanWriter = {human:human.address, author:human.address, agent:false};
    const agentWriter = {human:human.address, author:human.address, agent:true};
    writes.profile(humanWriter,'Human','human bio');
    writes.profile(agentWriter,'Agent','agent bio');
    expect(store.state.profiles[human.address.toLowerCase()]?.displayName).toBe('Human');
    expect(store.state.profiles[`agent:${human.address.toLowerCase()}`]?.displayName).toBe('Agent');
    const mapped = Object.keys((await import('../../src/web/standing.js')).fixtureAccounts)[0]!;
    const participant = (await import('../../src/web/standing.js')).fixtureAccounts[mapped]!;
    store.state.wiki.page.watching[participant] = true;
    writes.wiki({...agentWriter,human:mapped as `0x${string}`}, [], 'edit', false, false);
    expect(store.state.wiki.page.watching[participant]).toBe(true);
    const revoked=writes.draft(await writes.writer(undefined,token,'post','governance'),'governance','Another','Body');
    links.change(human.address,revoked.linkId,'revoke');
    await expect(writes.publishDraft(human.address,revoked.id)).rejects.toThrow('Agent link is unavailable.');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
it('keeps human and agent profile records separate even for the same address', () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-profile-'));
  try {
    const store=new ContentStore(dir), standing:StandingSource={attested:()=>true,standing:()=> 'good'};
    const writes=new ContentWrites(store,new AgentLinks(store,standing),standing);
    const address=privateKeyToAccount(generatePrivateKey()).address;
    writes.profile({human:address,author:address,agent:false},'Human','human');
    writes.profile({human:address,author:address,agent:true},'Agent','agent');
    expect(store.state.profiles[address.toLowerCase()]?.displayName).toBe('Human');
    expect(store.state.profiles[`agent:${address.toLowerCase()}`]?.displayName).toBe('Agent');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
it('leaves the human watch preference unchanged for an agent edit', async () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-watch-'));
  try {
    const store=new ContentStore(dir), standing:StandingSource={attested:()=>true,standing:()=> 'good'};
    const writes=new ContentWrites(store,new AgentLinks(store,standing),standing);
    const accounts=(await import('../../src/web/standing.js')).fixtureAccounts;
    const address=Object.keys(accounts)[0]! as `0x${string}`, participant=accounts[address]!;
    store.state.wiki.page.watching[participant]=true;
    writes.wiki({human:address,author:'synthetic-agent',agent:true},[], 'edit',false,false);
    expect(store.state.wiki.page.watching[participant]).toBe(true);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it('does not acknowledge a new publication after a failed save', async () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-save-failure-'));
  try {
    const human=privateKeyToAccount(generatePrivateKey()).address, agent=privateKeyToAccount(generatePrivateKey()).address;
    const standing:StandingSource={attested:()=>true,standing:()=> 'good'};
    const store=new ContentStore(dir);
    store.state.links.push({id:'link',human,agent,scopes:['post'],expiry:Math.floor(Date.now()/1000)+60,nonce:'n',tokenHash:'t',revoked:false});
    store.state.drafts.push({id:'new-draft',human,agent,linkId:'link',topic:'governance',title:'Save test',body:'Body'}); store.save();
    const writes=new ContentWrites(store,new AgentLinks(store,standing),standing);
    vi.spyOn(store,'save').mockImplementationOnce(()=>{throw Error('disk full');});
    await expect(writes.publishDraft(human,'new-draft')).rejects.toThrow('disk full');
    expect(store.state.social.posts.some(p=>p.title==='Save test')).toBe(false);
    expect(new ContentStore(dir).state.drafts.some(d=>d.id==='new-draft')).toBe(true);
    expect((await writes.publishDraft(human,'new-draft')).title).toBe('Save test');
    expect(new ContentStore(dir).state.social.posts.filter(p=>p.title==='Save test')).toHaveLength(1);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
