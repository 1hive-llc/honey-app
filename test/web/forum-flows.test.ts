import { mkdtempSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ContentStore } from '../../src/web/content-store.js';
import { AgentLinks } from '../../src/web/agent-links.js';
import { ContentWrites } from '../../src/web/content-writes.js';

it('enforces author, revision, edit limits and persists tombstones and moderation', () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-forum-'));
  try {
    const store=new ContentStore(dir,'empty');
    const standing={attested:()=>true,standing:()=> 'good' as const};
    const writes=new ContentWrites(store,new AgentLinks(store,standing),standing,{});
    const human='0x0000000000000000000000000000000000000001' as const;
    const other='0x0000000000000000000000000000000000000002' as const;
    const owner={human,author:human,agent:false}, stranger={human:other,author:other,agent:false};
    const post=writes.post(owner,'governance','Title','Initial');
    expect(()=>writes.editPost(stranger,post.id,null,'Other',1)).toThrow('Only the author');
    writes.editPost(owner,post.id,null,'Updated',1);
    expect(()=>writes.editPost(owner,post.id,null,'Stale',1)).toThrow('Reload the latest');
    writes.linkPost(owner,post.id,'decision','12');
    const late=writes.post(owner,'governance','Older','Older body'); late.createdAt=Date.now()-25*60*60_000;
    expect(()=>writes.editPost(owner,late.id,null,'Too late',1)).toThrow('edit window');
    writes.editPost(owner,late.id,null,null,1); expect(store.state.social.posts.find(p=>p.id===late.id)?.deleted).toBe(true);
    const reply=writes.reply(owner,post.id,'Reply',null);
    writes.editPost(owner,post.id,reply.id,'Changed',1);
    writes.hidePost(post.id,reply.id);
    writes.editPost(owner,post.id,null,null,2);
    const saved=new ContentStore(dir,'empty').state.social.posts.find(p=>p.id===post.id)!;
    expect(saved).toMatchObject({deleted:true,body:'',link:{type:'decision',href:'#/decisions/12'}});
    expect(saved.replies[0]).toMatchObject({text:'Changed',edits:1,hidden:{reason:'Hidden by moderator'}});
    expect(()=>writes.editPost(owner,post.id,null,'Again',2)).toThrow('already been deleted');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
