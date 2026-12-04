#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import catalog from '../content/launch/catalog.json' with { type: 'json' };

const { values } = parseArgs({
  options: { base: { type: 'string' }, out: { type: 'string' }, proposal: { type: 'string' }, suffix: { type: 'string' } },
});
if (!values.base || !values.out || !/^[1-9]\d*$/.test(values.proposal ?? '') ||
    !/^[a-z0-9-]*$/.test(values.suffix ?? '') || !process.env.CHROMIUM_PATH) {
  throw Error('Set CHROMIUM_PATH and supply --base URL --out DIR --proposal ID [--suffix old|new].');
}
const base = new URL(values.base);
assert.equal(base.protocol, 'http:');
assert.equal(base.hostname, '127.0.0.1');
assert.equal(base.href, base.origin + '/');

const root = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const outsideRepository = path => {
  const fromRoot = relative(root, path);
  return fromRoot === '..' || fromRoot.startsWith('..' + sep);
};
const output = resolve(values.out);
assert(outsideRepository(output), 'Use a screenshot directory outside the repository.');
// Resolve existing ancestors before creating anything through a symlink.
async function resolvedPath(path) {
  try { return await realpath(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return resolve(await resolvedPath(resolve(path, '..')), relative(resolve(path, '..'), path));
  }
}
assert(outsideRepository(await resolvedPath(output)), 'Use a screenshot directory outside the repository.');
await mkdir(output, { recursive: true });

const views = [
  ['feed', '#/forum', '.forum-row'],
  ['post', '#/forum/post/' + catalog.threads[0].id, 'h1'],
  ['disputes', '#/disputes', '.disputes-page h1'],
  ['wiki', '#/wiki/how-support-works', '.wiki-community-article h1'],
  ['proposal', '#/proposal/' + values.proposal, 'h1'],
];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'UTC' });
    try {
      // Keep launch-content timestamps and relative ages comparable across releases.
      const page = await context.newPage();
      const now = Number(process.env.HONEY_WALKTHROUGH_NOW_MS);
      if (now) await page.clock.setFixedTime(new Date(now));
      for (const [name, hash, selector] of views) {
        await page.goto(new URL(hash, base).href);
        const main = page.locator('main');
        await main.locator(selector).first().waitFor();
        await page.waitForLoadState('networkidle');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const heading = name === 'feed' ? 'Feed' : await main.locator('h1').first().textContent();
        assert(!/unavailable|could not load|not found/i.test(heading), heading);
        if (name === 'post') assert.equal(heading, 'Welcome to the 1Hive pilot');
        if (name === 'wiki') assert.equal(heading, 'How support works');
        const suffix = values.suffix ? '-' + values.suffix : '';
        await page.screenshot({ path: resolve(output, `${name}-${width}${suffix}.png`), fullPage: true, animations: 'disabled' });
        console.log(`${width} ${name} · ${heading}`);
      }
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
