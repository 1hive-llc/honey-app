/** Render community Markdown as escaped text and allowlisted links. */
export function safeMarkdown(value, escape) {
  const lines = String(value ?? '').split(/\r?\n/);
  function inline(input) {
    const tokens = /\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|\[([^\]\n]{1,200})\]\(([^\s)]+)\)/g;
    let result='', offset=0;
    for (const token of input.matchAll(tokens)) {
      result+=escape(input.slice(offset,token.index));
      const [,code,strong,em,label,target]=token;
      if (code) result+=`<code>${escape(code)}</code>`;
      else if (strong) result+=`<strong>${inline(strong)}</strong>`;
      else if (em) result+=`<em>${escape(em)}</em>`;
      else if (/^#\/[a-zA-Z0-9/_-]*(?:\?[a-zA-Z0-9_%&=+.-]+)?$/.test(target)) result+=`<a href="${escape(target)}" rel="noopener noreferrer">${escape(label)}</a>`;
      else if (/^https?:\/\//i.test(target)) {
        try {
          const url = new URL(target);
          if (url.username || url.password) throw new Error();
          if (typeof location !== 'undefined' && url.origin === location.origin) result+=`<a href="${escape(url.href)}">${escape(label)}</a>`;
          else result+=`<a href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">${escape(label)} ↗</a>`;
        } catch { result+=escape(token[0]); }
      }
      else result+=escape(token[0]);
      offset=token.index+token[0].length;
    }
    return result+escape(input.slice(offset));
  }
  const html=[];
  const cells=line=>line.trim().replace(/^\||\|$/g,'').split('|').map(s=>s.trim());
  const list=/^\s*(-|\*|\d+\.)\s+(.+)/;
  for (let i=0;i<lines.length;) {
    const line=lines[i++], heading=/^(#{1,6})\s+(.+)$/.exec(line);
    if (!line.trim()) continue;
    if (line.startsWith('```')) {
      const block=[];
      while (i<lines.length && !lines[i].startsWith('```')) block.push(lines[i++]);
      i++; html.push(`<pre><code>${escape(block.join('\n'))}</code></pre>`);
    } else if (line.includes('|') && lines[i]?.includes('|') && cells(lines[i]).every(c=>/^:?-{3,}:?$/.test(c))) {
      i++;
      const labels=cells(line);
      const headers=labels.map(c=>`<th scope="col">${inline(c)}</th>`).join('');
      const rows=[];
      while(i<lines.length && lines[i].includes('|')) rows.push('<tr>'+cells(lines[i++]).map((c,index)=>`<td data-label="${escape(labels[index] ?? '')}">${inline(c)}</td>`).join('')+'</tr>');
      html.push(`<div class="prose-table"><table><thead><tr>${headers}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
    } else if (heading) {
      const level=Math.min(6,Math.max(2,heading[1].length));
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (list.test(line)) {
      const first=list.exec(line), numbered=/\d/.test(first[1]), tag=numbered?'ol':'ul', items=[first[2]];
      while(i<lines.length && list.test(lines[i])) {
        const next=list.exec(lines[i]);
        if (/\d/.test(next[1])!==numbered) break;
        items.push(next[2]); i++;
      }
      html.push(`<${tag}>${items.map(t=>`<li>${inline(t)}</li>`).join('')}</${tag}>`);
    } else if (line.startsWith('> ')) html.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
    else html.push(`<p>${inline(line)}</p>`);
  }
  return html.join('');
}
