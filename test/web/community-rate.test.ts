import { mkdtempSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ContentStore } from '../../src/web/content-store.js';
import { AgentLinks } from '../../src/web/agent-links.js';
import { ContentWrites } from '../../src/web/content-writes.js';
it('limits writes per address and releases the window', () => {
  vi.useFakeTimers(); const dir=mkdtempSync(join(scratchRoot(),'honey-rate-'));
  try {
    const store=new ContentStore(dir,'empty'), source={attested:()=>true,standing:()=> 'good' as const};
    const writes=new ContentWrites(store,new AgentLinks(store,source),source);
    for(let i=0;i<30;i++)writes.limit('0xABC');
    expect(()=>writes.limit('0xabc')).toThrow('Too many writes');
    expect(()=>writes.limit('0xdef')).not.toThrow();
    vi.advanceTimersByTime(60_001); expect(()=>writes.limit('0xabc')).not.toThrow();
  } finally {vi.useRealTimers();rmSync(dir,{recursive:true,force:true});}
});
it('rejects over-limit writes before performing another standing read', async () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-rate-read-'));
  try {
    const store=new ContentStore(dir,'empty'), attested=vi.fn(async()=>true), source={attested,standing:async()=> 'good' as const};
    const writes=new ContentWrites(store,new AgentLinks(store,source),source,{});
    const address='0x0000000000000000000000000000000000000001' as const;
    for(let i=0;i<30;i++) await writes.writer(address,undefined,'post','governance');
    await expect(writes.writer(address,undefined,'post','governance')).rejects.toThrow('Too many writes');
    expect(attested).toHaveBeenCalledTimes(30);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
