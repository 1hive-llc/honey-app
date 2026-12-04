import { mkdtempSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ContentStore } from '../../src/web/content-store.js';
import { AgentLinks } from '../../src/web/agent-links.js';
import { ContentWrites } from '../../src/web/content-writes.js';
it('creates, edits and reverts with attributed revisions and stale-write refusal', () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-wiki-'));
  try {
    const store=new ContentStore(dir,'empty'), standing={attested:()=>true,standing:()=> 'good' as const};
    const writes=new ContentWrites(store,new AgentLinks(store,standing),standing,{});
    const address='0x0000000000000000000000000000000000000001' as const, writer={human:address,author:address,agent:false};
    const page=writes.createPage(writer,'guide','governance','Guide','First');
    expect(()=>writes.createPage(writer,'guide','governance','Replace','Oops')).toThrow('already exists');
    writes.editPage(writer,'guide',1,'Second','Update');
    expect(()=>writes.editPage(writer,'guide',1,'Stale','Update')).toThrow('Reload');
    writes.revertPage(writer,'guide',2,1);
    expect(page.revisions.map(r=>r.text)).toEqual(['First','Second','First']);
    expect(page.revisions[2]).toMatchObject({revision:3,author:address,summary:'Reverted to revision 1'});
    expect(new ContentStore(dir,'empty').state.wikiPages?.guide).toEqual(page);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
