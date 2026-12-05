import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress, isAddress } from 'viem';
import { z } from 'zod';
import { ContentStore } from './content-store.js';
import { FORUM_TEXT_LIMIT } from './limits.js';

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
const catalogSchema = z.strictObject({
  sections:z.array(z.strictObject({name:z.string().min(1), pages:z.array(slug)})),
  threads:z.array(z.strictObject({file:slug, id:z.string().uuid(), pinned:z.boolean()}))
});
const launch = fileURLToPath(new URL('../../content/launch/', import.meta.url));
export function seedContent(dir:string, address:string, replace=false, source=launch) {
  if (!isAddress(address)) throw Error('Supply a valid wallet address with --author.');
  const author = getAddress(address);
  const catalog = catalogSchema.parse(JSON.parse(readFileSync(join(source,'catalog.json'),'utf8')));
  const store = new ContentStore(dir,'empty');
  const pages = store.state.wikiPages ??= {};
  const seen = new Set<string>();
  const counts = {created:0, replaced:0, unchanged:0};
  function article(file:string, key:string, limit:number) {
    if (seen.has(key)) throw Error('Duplicate launch entry: '+key);
    seen.add(key);
    const raw = readFileSync(join(source,file+'.md'),'utf8');
    const match = /^# ([^\n]+)\r?\n+([\s\S]+)$/.exec(raw);
    if (!match || match[1]!.length>200 || match[2]!.trim().length>limit) throw Error('Invalid launch article: '+file);
    return {title:match[1]!.trim(), text:match[2]!.trim()};
  }
  for (const section of catalog.sections) for (const slug of section.pages) {
    const {title,text} = article(slug,'wiki/'+slug,16000);
    const existing = Object.hasOwn(pages,slug) ? pages[slug] : undefined;
    const latest = existing?.revisions.at(-1);
    if (existing && !replace && existing.seedRevision !== latest?.revision) throw Error('Page has local edits: '+slug+'. Use --replace to publish a new revision.');
    if (existing && (!replace || (latest?.text===text && existing.title===title && existing.section===section.name))) {counts.unchanged++; continue;}
    const page = existing ?? {slug,topic:'community' as const,title,revisions:[]};
    const revision = (latest?.revision ?? 0)+1;
    Object.assign(page,{title,section:section.name,seedRevision:revision});
    page.revisions.push({revision,text,author,agent:false,summary:existing?'Replaced launch content':'Published launch content',createdAt:Date.now()});
    pages[slug] = page;
    if (existing) counts.replaced++; else counts.created++;
  }
  for (const entry of catalog.threads) {
    const {title,text} = article(entry.file,'forum/'+entry.id,FORUM_TEXT_LIMIT);
    const posts = store.state.social.posts;
    const existing = posts.find(p=>p.id===entry.id);
    const unchanged = existing && existing.seedRevision===existing.revisions.length && !existing.deleted;
    if (existing && !unchanged && !replace) throw Error('Thread has local edits: '+entry.file+'. Use --replace to publish a new revision.');
    if (existing && (!replace || (!existing.deleted && existing.title===title && existing.body===text && existing.pinned===entry.pinned))) {counts.unchanged++; continue;}
    const post:typeof posts[number] = existing ?? {id:entry.id, author, kind:'self', title, body:text, createdAt:Date.now(), votes:0, voted:false, replies:[], revisions:[]};
    Object.assign(post,{title,body:text,author,pinned:entry.pinned,deleted:false,seedRevision:post.revisions.length+1});
    post.revisions.unshift({hash:'0x'+createHash('sha256').update(text).digest('hex'),content:text,when:new Date().toISOString()});
    if (existing) {post.edits=(post.edits ?? 0)+1; counts.replaced++;} else {posts.push(post); counts.created++;}
  }
  if (counts.created || counts.replaced) store.save();
  return counts;
}
