import assert from 'node:assert/strict';
import { actor, withSyntheticBrowser } from './fixture-browser-helper.mjs';

await withSyntheticBrowser({}, async ({ page, open, api }) => {
  await open('disputes');
  await page.getByRole('heading', { name: 'Disputes', exact: true }).waitFor();
  const stake = await api('stake?account=' + actor);
  assert.equal(stake.eligible, true);
  const decision = await api('decisions/0');
  assert.equal(decision.id, '0');
  const settlement = await api('settlement/proposals/21');
  assert.equal(settlement.receipt.stage, 'before-callback');
});
