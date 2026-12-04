import assert from 'node:assert/strict';
import { actor, withSyntheticBrowser } from './fixture-browser-helper.mjs';

await withSyntheticBrowser({}, async ({ page, open, api }) => {
  await open('disputes/your-cases');
  await page.getByRole('heading', { name: 'Your cases' }).first().waitFor();
  const view = await api('keeper-cases?account=' + actor);
  assert.ok(view.rows.some(row => row.id === '21'));
});
