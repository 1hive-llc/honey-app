import { safeMarkdown } from './safe-markdown.js';

export function renderPageText(text, title, escape, pages=[]) {
  const linked = String(text).replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (whole,page,label) => {
    const title=page.trim().toLowerCase();
    const slug=pages.find(p=>p.title.toLowerCase()===title)?.slug ?? title.replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
    return slug ? `[${label || page}](#/wiki/${slug})` : whole;
  });
  const lines=linked.split('\n');
  if (lines[0]?.replace(/^#+\s*/, '').trim().toLowerCase() === title.trim().toLowerCase()) lines.shift();
  const start=lines.findIndex(line=>/^##\s+Deployed contracts\s*$/i.test(line));
  if (start<0) return safeMarkdown(lines.join('\n'),escape);
  let end=start+1; while(end<lines.length && !lines[end].trim()) end++;
  const rows=[];
  while(end<lines.length) {
    const match=/^([^:\n]{1,80}):\s*(0x[0-9a-fA-F]{40})\s*$/.exec(lines[end]);
    if(!match) break;
    rows.push({name:match[1],address:match[2]}); end++;
  }
  if(!rows.length) return safeMarkdown(lines.join('\n'),escape);
  const contracts=rows.map(({name,address})=>`<div class="wiki-contract"><span>${escape(name)}</span><details><summary title="${escape(address)}">${escape(address.slice(0,6)+'…'+address.slice(-4))}</summary><code>${escape(address)}</code></details><button type="button" class="text-action" data-copy-address="${escape(address)}" aria-label="Copy ${escape(name)} address">Copy</button></div>`).join('');
  return safeMarkdown(lines.slice(0,start).join('\n'),escape)+`<h2>Deployed contracts</h2><div class="wiki-contracts">${contracts}</div><p class="note" id="wiki-copy-status" role="status"></p>`+safeMarkdown(lines.slice(end).join('\n'),escape);
}

export function lineDiff(before, after, escape) {
  const a=String(before).split('\n'), b=String(after).split('\n');
  // Page input is bounded, and each cell stores the length of the remaining common subsequence.
  if ((a.length+1)*(b.length+1)>4_000_000) return `<h3>Earlier revision</h3><pre>${escape(before)}</pre><h3>Later revision</h3><pre>${escape(after)}</pre>`;
  const width=b.length+1, dp=new Uint16Array((a.length+1)*width);
  for(let i=a.length-1;i>=0;i--) for(let j=b.length-1;j>=0;j--) dp[i*width+j]=a[i]===b[j] ? dp[(i+1)*width+j+1]+1 : Math.max(dp[(i+1)*width+j],dp[i*width+j+1]);
  const parts=[]; let i=0,j=0, context=[];
  const flush=()=>{if(context.length){parts.push(`<details class="wiki-diff-context"><summary>${context.length} unchanged ${context.length===1?'line':'lines'}</summary>${context.map(line=>`<div>${escape(line)||'&nbsp;'}</div>`).join('')}</details>`);context=[];}};
  while(i<a.length || j<b.length) {
    if(i<a.length && j<b.length && a[i]===b[j]) {context.push(a[i]);i++;j++;continue;}
    flush();
    if(j<b.length && (i===a.length || dp[i*width+j+1]>dp[(i+1)*width+j])) parts.push(`<div class="wiki-diff-line added"><span aria-hidden="true">+</span> ${escape(b[j++])||'&nbsp;'}</div>`);
    else parts.push(`<div class="wiki-diff-line removed"><span aria-hidden="true">−</span> ${escape(a[i++])||'&nbsp;'}</div>`);
  }
  flush(); return parts.join('');
}
