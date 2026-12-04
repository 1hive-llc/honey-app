import { expect, it } from 'vitest';
import { lineDiff, renderPageText } from '../../src/web/app/wiki-render.js';
const e=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
it('renders a compact contract list and avoids duplicating the page title',()=>{
  const address='0x'+'12'.repeat(20), html=renderPageText(`# Honey pilot guide\n\n## Deployed contracts\nIdentity registry: ${address}\n\n## Known limitations\nNone.`, 'Honey pilot guide',e);
  expect(html).not.toContain('<h2>Honey pilot guide</h2>');expect(html).toContain('wiki-contract');expect(html).toContain(`title="${address}"`);expect(html).toContain(`data-copy-address="${address}"`);
});
it('diffs individual lines with collapsed unchanged context and escapes HTML',()=>{
  const html=lineDiff('same\nold <img>\nlast','same\nnew <script>\nlast',e);
  expect(html.match(/1 unchanged line/g)).toHaveLength(2); expect(html).toContain('wiki-diff-line removed');expect(html).toContain('wiki-diff-line added');expect(html).not.toContain('<script>');expect(html).toContain('&lt;script&gt;');
});
it('resolves wiki links with a title or a separate label',()=>{
  const html=renderPageText('[[Why Honey?]] and [[Demo Honey|the pilot token]]','Page',e);
  expect(html).toContain('href="#/wiki/why-honey"');
  expect(html).toContain('href="#/wiki/demo-honey" rel="noopener noreferrer">the pilot token</a>');
});
