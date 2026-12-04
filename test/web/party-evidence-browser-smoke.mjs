import assert from 'node:assert/strict';
import { actor, withSyntheticBrowser } from './fixture-browser-helper.mjs';

await withSyntheticBrowser({ partyEvidence: true }, async ({ page, open, api }) => {
  await open('proposal/21');
  await page.getByRole('heading', { name: 'Orchard maintenance grant' }).waitFor();
  assert.equal((await api('evidence/proposals/21?account=' + actor)).actionId, '121');
});
