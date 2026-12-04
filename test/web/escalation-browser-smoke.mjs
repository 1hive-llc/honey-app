import assert from 'node:assert/strict';
import { other, withSyntheticBrowser } from './fixture-browser-helper.mjs';

await withSyntheticBrowser({ escalation: 'waiting' }, async ({ page, open, api }) => {
  await open('proposal/21');
  await page.getByRole('heading', { name: 'Orchard maintenance grant', exact: true }).waitFor();
  assert.equal((await api('escalation/proposals/21?account=' + other)).actionId, '121');
});
