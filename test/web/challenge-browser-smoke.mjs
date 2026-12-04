import assert from 'node:assert/strict';
import { actor, withSyntheticBrowser } from './fixture-browser-helper.mjs';

await withSyntheticBrowser({}, async ({ page, open, api }) => {
  await open('challenge/20');
  await page.getByRole('heading', { name: 'Challenge proposal #20' }).waitFor();
  await page.getByRole('button', { name: 'Challenge proposal', exact: true }).click();
  await page.getByRole('heading', { name: 'Challenge costs' }).waitFor();
  const quote = await api('challenge/proposals/20?account=' + actor);
  assert.equal(quote.eligible, true);
  const preview = await api('preview/challenge', { kind: 'proposals', id: '20', account: actor,
    blockHash: quote.blockHash, offerHny: '1', context: 'Synthetic public rationale' });
  assert.equal(preview.submitted, false);
  assert.equal(preview.actionId, '120');
});
