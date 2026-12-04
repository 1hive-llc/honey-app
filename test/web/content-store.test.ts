import { mkdtempSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ContentStore, resetContentStore } from '../../src/web/content-store.js';

it('seeds, persists and resets the demo state', () => {
  const dir = mkdtempSync(join(scratchRoot(), 'honey-store-test-'));
  try {
    const store = new ContentStore(dir);
    expect(store.state.social.posts.some(p => p.id === 'pollinator')).toBe(true);
    expect(store.state.wiki.page.sections.length).toBeGreaterThan(0);
    store.state.profiles['synthetic'] = { displayName: 'A', bio: 'B' };
    store.save();
    expect(new ContentStore(dir).state.profiles.synthetic?.bio).toBe('B');
    resetContentStore(dir);
    expect(new ContentStore(dir).state.profiles).toEqual({});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('refuses an unmarked store with an explicit format error', async () => {
  const { writeFileSync } = await import('node:fs');
  const { webServer } = await import('../../src/web/server.js');
  const { profile } = await import('./fixture.js');
  const dir = mkdtempSync(join(scratchRoot(), 'honey-legacy-'));
  try {
    const store = new ContentStore(dir);
    delete store.state.schemaVersion;
    writeFileSync(store.path, JSON.stringify(store.state));
    expect(() => webServer(profile, async () => ({}), 'fixture', 20000, undefined, {dataDir:dir})).toThrow('Unsupported content store format.');
    resetContentStore(dir);
    expect(new ContentStore(dir).state.schemaVersion).toBe(2);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('keeps the previous snapshot readable after two interrupted writes', async () => {
  const { execFileSync } = await import('node:child_process');
  const dir = mkdtempSync(join(scratchRoot(), 'honey-atomic-'));
  try {
    const store = new ContentStore(dir);
    store.state.profiles.saved = {displayName:'Previous',bio:''}; store.save();
    const script = `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
      const {ContentStore} = await import('./src/web/content-store.ts');
      const store = new ContentStore(process.argv[1]); store.state.profiles.saved.displayName = 'New';
      const original = fs.writeFileSync; fs.writeFileSync = (fd, data, ...rest) => {
        if (typeof fd === 'number') { original(fd, String(data).slice(0, 12)); throw Error('interrupted'); }
        return original(fd, data, ...rest);
      }; syncBuiltinESMExports();
      try { store.save(); process.exit(2); } catch (e) { if (e.message !== 'interrupted') throw e; }`;
    for (let i=0;i<2;i++) {
      execFileSync(process.execPath,['--import','tsx','--input-type=module','-e',script,dir]);
      expect(new ContentStore(dir).state.profiles.saved?.displayName).toBe('Previous');
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('keeps a published draft committed when directory fsync fails', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(scratchRoot(), 'honey-dir-sync-'));
  try {
    const script = `import assert from 'node:assert/strict';
      import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
      const {ContentStore} = await import('./src/web/content-store.ts');
      const {AgentLinks} = await import('./src/web/agent-links.ts');
      const {ContentWrites} = await import('./src/web/content-writes.ts');
      const human = '0x0000000000000000000000000000000000000001';
      const agent = '0x0000000000000000000000000000000000000002';
      const standing = {attested:()=>true, standing:()=> 'good'};
      const store = new ContentStore(process.argv[1]);
      store.state.links.push({id:'link',human,agent,scopes:['post'],expiry:Math.floor(Date.now()/1000)+60,nonce:'n',tokenHash:'t',revoked:false});
      store.state.drafts.push({id:'draft',human,agent,linkId:'link',topic:'governance',title:'Sync test',body:'Body'}); store.save();
      const writes = new ContentWrites(store,new AgentLinks(store,standing),standing);
      const original = fs.fsyncSync; let injected = 0;
      fs.fsyncSync = fd => { if (fs.fstatSync(fd).isDirectory()) { injected++; throw Object.assign(new Error('directory sync failed'),{code:'EIO'}); } return original(fd); };
      syncBuiltinESMExports();
      const post = await writes.publishDraft(human,'draft');
      fs.fsyncSync = original; syncBuiltinESMExports();
      assert.equal(injected,1);
      const check = state => { assert.equal(state.drafts.some(d=>d.id==='draft'),false); assert.equal(state.publishedDrafts.draft,human); assert.equal(state.social.posts.find(p=>p.draftId==='draft')?.id,post.id); };
      check(store.state); check(new ContentStore(process.argv[1]).state);
      store.save(); check(new ContentStore(process.argv[1]).state);`;
    const result = spawnSync(process.execPath, ['--import','tsx','--input-type=module','-e',script,dir], {encoding:'utf8'});
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('directory sync failed');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('refuses null as an unsupported snapshot', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(scratchRoot(), 'honey-null-'));
  try { writeFileSync(join(dir,'state.jsonl'), 'null'); expect(() => new ContentStore(dir)).toThrow('Unsupported content store format'); }
  finally { rmSync(dir,{recursive:true,force:true}); }
});

it('preserves read errors and reports unsupported directory sync only once', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(scratchRoot(), 'honey-sync-test-'));
  try {
    const script = `import assert from 'node:assert/strict'; import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
      const {ContentStore} = await import('./src/web/content-store.ts'); const store = new ContentStore(process.argv[1]);
      const read = fs.readFileSync; fs.readFileSync = () => {throw Object.assign(Error('read denied'),{code:'EACCES'});}; syncBuiltinESMExports();
      assert.throws(() => new ContentStore(process.argv[1]), /read denied/); fs.readFileSync = read; syncBuiltinESMExports();
      const sync = fs.fsyncSync; let warnings = []; console.warn = (...args) => warnings.push(args);
      fs.fsyncSync = fd => {if (fs.fstatSync(fd).isDirectory()) throw Object.assign(Error('unsupported'),{code:'ENOTSUP'}); return sync(fd);}; syncBuiltinESMExports();
      store.save(); store.save(); assert.equal(warnings.length,1); assert.equal(warnings[0].length,1);`;
    const result = spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script,dir],{encoding:'utf8'});
    expect(result.status, result.stderr).toBe(0);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('rolls back every writer when snapshot publication fails', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(scratchRoot(), 'honey-rollback-'));
  try {
    const script = `import assert from 'node:assert/strict'; import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
      import {generatePrivateKey,privateKeyToAccount} from 'viem/accounts';
      const {ContentStore} = await import('./src/web/content-store.ts'); const {AgentLinks,linkDomain,linkTypes} = await import('./src/web/agent-links.ts'); const {ContentWrites} = await import('./src/web/content-writes.ts');
      const human=privateKeyToAccount(generatePrivateKey()), agent=privateKeyToAccount(generatePrivateKey());
      const standing={attested:a=>a.toLowerCase()===human.address.toLowerCase(),standing:()=> 'good'};
      const store=new ContentStore(process.argv[1]), links=new AgentLinks(store,standing), writes=new ContentWrites(store,links,standing);
      const input={human:human.address,agent:agent.address,scopes:['post'],expiry:Math.floor(Date.now()/1000)+600,nonce:'0x'+'12'.repeat(32)};
      const sign=i=>human.signTypedData({domain:linkDomain,types:linkTypes,primaryType:'AgentLink',message:{...i,expiry:BigInt(i.expiry)}});
      const created=await links.create(human.address,input,await sign(input));
      const fresh={...input,nonce:'0x'+'13'.repeat(32)}, signature=await sign(fresh);
      const writer={human:human.address,author:human.address,agent:false}, agentWriter={...writer,agent:true,linkId:created.link.id};
      const section=store.state.wiki.page.sections[0].id;
      const original=fs.writeFileSync;
      const attempts=[['create',()=>links.create(human.address,fresh,signature)],['rotate',()=>links.change(human.address,created.link.id,'rotate')],['revoke',()=>links.change(human.address,created.link.id,'revoke')],['post',()=>writes.post(writer,'governance','Title','Body')],['draft',()=>writes.draft(agentWriter,'governance','Title','Body')],['reply',()=>writes.reply(writer,'pollinator','Reply',null)],['wiki',()=>writes.wiki(writer,[{id:section,text:'New'}],'Edit',false,false)],['vote',()=>writes.vote(writer,'pollinator')],['profile',()=>writes.profile(writer,'New','Bio')]];
      for (const [name,attempt] of attempts) { const before=structuredClone(store.state); fs.writeFileSync=(fd,...args)=>{if(typeof fd==='number')throw Error('disk full');return original(fd,...args)}; syncBuiltinESMExports();
        try { await assert.rejects(async()=>attempt(),/disk full/,name); } finally {fs.writeFileSync=original;syncBuiltinESMExports();}
        assert.deepEqual(store.state,before,name); assert.deepEqual(new ContentStore(process.argv[1]).state,before,name);
      }`;
    const result = spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script,dir],{encoding:'utf8'});
    expect(result.status, result.stderr).toBe(0);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('starts a chain store empty and preserves it on restart', () => {
  const dir = mkdtempSync(join(scratchRoot(), 'honey-empty-'));
  try {
    const state = new ContentStore(dir, 'empty').state;
    expect(state.social.posts).toEqual([]);
    expect(state.social.participants).toEqual({});
    expect(state.social.humans).toEqual({});
    expect(state.social.agents).toEqual({});
    expect(state.wiki.page).toBeNull();
    expect(state.wiki.contributions).toEqual([]);
    expect(state.profiles).toEqual({});
    expect(state.links).toEqual([]);
    expect(state.votes).toEqual({});
    expect(new ContentStore(dir, 'empty').state).toEqual(state);
    expect(JSON.stringify(state)).not.toMatch(/wren|kestrel|pollinator|Common pool/i);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
