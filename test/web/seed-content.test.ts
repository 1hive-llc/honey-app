import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { ContentStore } from '../../src/web/content-store.js';
import { seedContent } from '../../src/web/seed-content.js';
it('seeds once, protects edits and appends a replacement revision',()=>{
  const dir=mkdtempSync(join(scratchRoot(),'seed-content-')), author='0x'+'ab'.repeat(20);
  writeFileSync(join(dir,'catalog.json'),JSON.stringify({sections:[{name:'Pilot',pages:['one']}],threads:[]}));
  writeFileSync(join(dir,'one.md'),'# One\n\nExample');
  expect(()=>seedContent(dir,'invalid',false,dir)).toThrow('Supply a valid wallet address with --author.');
  expect(seedContent(dir,author,false,dir).created).toBe(1);
  const store=new ContentStore(dir), before=readFileSync(store.path);
  expect(seedContent(dir,author,false,dir).unchanged).toBe(1);
  expect(readFileSync(store.path)).toEqual(before);
  const page=store.state.wikiPages!.one!;
  page.revisions.push({...page.revisions[0]!,revision:2,text:'Human edit'}); store.save();
  expect(()=>seedContent(dir,author,false,dir)).toThrow('Page has local edits: one. Use --replace to publish a new revision.');
  expect(seedContent(dir,author,true,dir).replaced).toBe(1);
  expect(new ContentStore(dir).state.wikiPages!.one!.revisions.map(r=>r.text)).toEqual(['Example','Human edit','Example']);
});

it('runs the published catalog from another working directory',async()=>{
  const {execFileSync}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const dir=mkdtempSync(join(scratchRoot(),'launch-entry-'));
  const cli=fileURLToPath(new URL('../../bin/honey-demo.mjs',import.meta.url));
  const run=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[cli,'seed-content','--data-dir',dir,'--author','0x'+'ab'.repeat(20),...args],{cwd:dir,encoding:'utf8'}));
  expect(run()).toEqual({created:36,replaced:0,unchanged:0});
  expect(run()).toEqual({created:0,replaced:0,unchanged:36});
  expect(run('--replace')).toEqual({created:0,replaced:0,unchanged:36});
  const {state}=new ContentStore(dir);
  expect(Object.values(state.wikiPages!).every(p=>p.revisions.length===1 && p.revisions[0]?.revision===1)).toBe(true);
  expect(state.social.posts[0]?.revisions).toHaveLength(1);
  expect(state.social.posts).toHaveLength(1);
  expect(state.social.posts[0]).toMatchObject({pinned:true,title:'Welcome to the 1Hive pilot'});
  expect(Object.keys(state.wikiPages!)).toHaveLength(35);
  expect(state.wikiPages!['how-support-works']?.title).toBe('How support works');
  expect(state.wikiPages!['become-a-keeper']?.revisions[0]?.text).toContain('How often will I be drawn?');
  expect(new Set(Object.values(state.wikiPages!).map(p=>p.section)).size).toBe(7);
});

it('publishes only changed content on replacement, independent of the seed author',()=>{
  const dir=mkdtempSync(join(scratchRoot(),'seed-replace-'));
  const author='0x'+'ab'.repeat(20), other='0x'+'cd'.repeat(20);
  const catalog={sections:[{name:'Pilot',pages:['page']}],threads:[{file:'thread',id:'10000000-0000-4000-8000-000000000001',pinned:true}]};
  writeFileSync(join(dir,'catalog.json'),JSON.stringify(catalog));
  for (const file of ['page','thread']) writeFileSync(join(dir,file+'.md'),'# Title\n\nFirst');
  seedContent(dir,author,false,dir);
  const store=new ContentStore(dir), before=readFileSync(store.path);
  expect(seedContent(dir,other,true,dir)).toEqual({created:0,replaced:0,unchanged:2});
  expect(readFileSync(store.path)).toEqual(before);
  writeFileSync(join(dir,'thread.md'),'# Title\n\nSecond');
  expect(seedContent(dir,other,true,dir)).toEqual({created:0,replaced:1,unchanged:1});
  const state=new ContentStore(dir).state;
  expect(state.social.posts[0]?.revisions.map(r=>r.content)).toEqual(['Second','First']);
  expect(state.wikiPages!.page!.revisions).toHaveLength(1);
  expect(seedContent(dir,other,true,dir).unchanged).toBe(2);
});
