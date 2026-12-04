import { expect, it } from 'vitest';
import { safeMarkdown } from '../../src/web/app/safe-markdown.js';
const e = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
it('escapes HTML and permits only safe Markdown link destinations', () => {
  const out=safeMarkdown('<img src=x onerror=alert(1)> [bad](javascript:alert) [ok](https://example.org/a?x=1&y=2) [guide](#/wiki/honey-pilot)',e);
  expect(out).not.toContain('<img'); expect(out).not.toContain('href="javascript:');
  expect(out).toContain('&lt;img'); expect(out).toContain('href="https://example.org/a?x=1&amp;y=2"');
  expect(out).toContain('href="#/wiki/honey-pilot"');
  expect(safeMarkdown('[x](https://example.org/"onmouseover=alert)',e)).not.toContain('"onmouseover');
});
it('renders structured community writing with literal fenced code',()=>{
  const html=safeMarkdown('## Guide\n> **Start here**\n1. First\n2. Second\n| A | B |\n| --- | --- |\n| x | y |\n```\n<example>\n```',e);
  for(const part of ['<h2>Guide</h2>','<blockquote><strong>Start here</strong>','<ol><li>First</li><li>Second</li>','<th scope="col">A</th>','<td data-label="B">y</td>','<pre><code>&lt;example&gt;</code></pre>']) expect(html).toContain(part);
});
