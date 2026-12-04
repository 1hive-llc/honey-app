import assert from 'node:assert/strict';
import { withSyntheticBrowser } from './fixture-browser-helper.mjs';

await withSyntheticBrowser({ appeal: 'known' }, async ({ page, open, api }) => {
  await open('proposal/21');
  await page.getByRole('heading', { name: 'Orchard maintenance grant' }).waitFor();
  const window = await api('appeal/proposals/21');
  assert.equal(window.id, '21');
  assert.equal(window.choices.length, 3);
});
