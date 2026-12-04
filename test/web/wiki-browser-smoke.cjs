const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { start } = require('./session-smoke-helper.cjs');
(async () => {
  let browser, session;
  try {
    browser = await chromium.launch({ ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}), args: ['--disable-background-networking'] });
    session = await start(browser); const { url, page, signIn } = session;
    const errors = [], requests = [], posts = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('request', r => { requests.push(r.url()); if (r.method() === 'POST') posts.push([new URL(r.url()).pathname, r.postDataJSON()]); });
    await page.goto(url + '/#/wiki');
    await page.getByRole('heading', { name: 'Common pool', exact: true }).waitFor();
    assert.equal(await page.locator('#wiki-actor').count(), 0);
    await signIn('wren.eth');
    assert.equal(await page.locator('.rail #wiki-actor').count(), 0);
    if (process.env.HONEY_SCREENSHOT_DIR) {
      const dir = process.env.HONEY_SCREENSHOT_DIR; fs.mkdirSync(dir, { recursive: true });
      for (const [screen, route, source] of [['wiki','wiki','wiki'], ['edit','wiki/edit','wiki-edit'], ['join','wiki/join','topic-join'], ['challenge','wiki/challenge','standing-challenge']]) {
        for (const width of [1280, 390]) for (const theme of ['dark', 'light']) {
          await page.setViewportSize({ width, height: 900 });
          await page.goto(url + '/#/' + route); await page.getByRole('heading', { name: { wiki: 'Common pool', edit: 'Edit “Common pool”', join: 'Start taking part in Governance', challenge: 'Challenge lark.eth in Governance' }[screen], exact: true }).waitFor();
          if (await page.locator('html').getAttribute('data-theme') !== theme) await page.evaluate(choice => document.querySelector(`[data-theme-choice="${choice}"]`).click(), theme);
          if (screen === 'join') { await page.locator('[name=agree]').check(); await page.locator('[name=risk]').check(); await page.getByRole('button', { name: 'Join topic', exact: true }).click(); await page.getByText('Practice only', { exact: true }).waitFor(); }
          await page.screenshot({ path: `${dir}/${screen}-${width}-${theme}.png`, fullPage: true });
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${screen} ${width} overflow`);

        }
      }
    }
    await page.goto(url + '/#/wiki');
    await page.getByRole('heading', { name: 'Common pool', exact: true }).waitFor();
    assert.equal(await page.locator('.w-tabs .count').innerText(), '4');
    assert.equal(await page.locator('.article .topic').innerText(), 'Governance');
    await page.locator('#wiki-rules-toggle').click(); assert.equal(await page.locator('#wiki-rules-toggle').getAttribute('aria-expanded'), 'true');
    await page.goto(url + '/#/wiki/edit');
    await page.locator('#wiki-diff-count').waitFor();
    assert.equal(await page.locator('#wiki-diff-count').innerText(), '0 sections · +0 −0');
    assert.equal(await page.locator('[data-view=write]').getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('[name=summary]').inputValue(), '');
    await page.getByRole('button', { name: 'Show changes' }).click();
    assert.match(await page.locator('#wiki-diff').innerText(), /No changes yet/);
    assert.equal(await page.locator('[name=watch]').isChecked(), true);
    await page.goto(url + '/#/wiki');
    await signIn('sparrow.eth');
    await page.getByText('Join Governance to edit', { exact: true }).waitFor();
    await page.goto(url + '/#/wiki/edit');
    await page.getByRole('link', { name: 'Join topic', exact: true }).waitFor();
    await page.goto(url + '/#/wiki');
    await signIn('finch.eth');
    await page.getByText('Editing paused', { exact: true }).waitFor();
    await page.goto(url + '/#/wiki/edit');
    await page.getByText('Editing paused', { exact: true }).waitFor();
    await signIn('wren.eth');
    await page.getByRole('button', { name: 'Write', exact: true }).click();
    await page.locator('textarea[name="limits"]').fill('A synthetic change to the spending limits.');
    await page.getByRole('button', { name: 'Show changes' }).click();
    await page.locator('#wiki-diff .diff-insert').first().waitFor();
    assert.match(await page.locator('#wiki-diff').innerText(), /synthetic change/);
    await page.getByRole('button', { name: 'Write', exact: true }).click();
    await page.locator('textarea[name="summary"]').fill('Clarify the limit');
    await page.getByRole('button', { name: 'Publish changes' }).click();
    await page.getByText('Clarify the limit', { exact: true }).first().waitFor();
    await page.goto(url + '/#/wiki/join');
    await page.locator('[name="agree"]').check(); await page.locator('[name="risk"]').check();
    await page.getByRole('button', { name: 'Join topic', exact: true }).click();
    await page.getByText('Practice only', { exact: true }).waitFor();
    assert.match(await page.locator('#wiki-result').innerText(), /25 HNY/);
    await page.goto(url + '/#/wiki/challenge');
    assert.equal(await page.locator('[name=rule]').count(), 0);
    assert.doesNotMatch(await page.locator('.wiki-contribs').innerText(), /forum-r4|rev-24|rev-26|rev-41/);
    await page.locator('[name="reason"]').fill('Repeated unexplained removals.');
    assert.equal(await page.locator('#reason-count').innerText(), 'Public · 30 / 2,000');
    assert.match(await page.locator('.wiki-contribs').innerText(), /rev 24/);
    await page.getByRole('button', { name: 'Challenge standing', exact: true }).click();
    await page.getByText('Practice only', { exact: true }).waitFor();
    assert.equal(Object.hasOwn(posts.filter(([path]) => path === '/api/wiki/challenge-preview').at(-1)[1], 'rules'), false);
    assert.deepEqual(errors, []);
    assert(requests.every(r => new URL(r).origin === url));
    console.log('Wiki: standing gates, edit diff and publication, history, join and challenge fixture previews, responsive screenshots.');
  } finally {
    await session?.close();
    await browser?.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
