import assert from 'node:assert/strict';
import { withSyntheticBrowser } from './fixture-browser-helper.mjs';

await withSyntheticBrowser({}, async ({ page, open }) => {
  await open('forum');
  await page.getByRole('region', { name: 'Feed' }).waitFor();
  await open('proposal/20');
  await page.getByRole('heading', { name: 'Publish the stewardship notes', exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Proposal source ↗' }).getAttribute('href'), 'https://example.test/proposals/stewardship');
  await open('case/21');
  await page.getByRole('heading', { name: 'Should “Orchard maintenance grant” stand?' }).waitFor();
  await page.getByText('Keepers voting', { exact: false }).first().waitFor();
});
