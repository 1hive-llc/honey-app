const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
(async () => {
  const server = spawn(process.execPath, ['bin/honey-web.mjs', '--port', '0']); let browser;
  try {
    const url = await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('startup timeout')), 15000); server.stdout.on('data', d => { const m = String(d).match(/http:\/\/127\.0\.0\.1:\d+/); if (m) { clearTimeout(timer); resolve(m[0]); } }); server.once('exit', code => reject(Error('server exited ' + code))); });
    browser = await chromium.launch({ ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}), args: ['--disable-background-networking'] });
    const page = await browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(String(e)));
    const address = '0x1111111111111111111111111111111111111111'; let state = 'none'; let fail = false;
    await page.route('**/api/networks', r => r.fulfill({ json: { selected: 'deployment', networks: [{id:'deployment',label:'Local fork',enabled:true}] } }));
    await page.route('**/api/identity-actors', r => r.fulfill({ json: { actors: state === 'verified' ? { verifiedKeeper: address } : { pendingApplicant: address } } }));
    await page.route('**/api/identity?*', r => fail ? r.fulfill({ status: 503, json: { error: { message: 'unavailable' } } }) : r.fulfill({ json: { mode: 'profile', chainId: 31337, block: '42', identity: { account: address, applicationId: state === 'none' ? '0' : '12', disputeId: '0', applicationStatus: state, challengeDeadline: '1893456000', verified: state === 'verified' } } }));
    const cases = { none: 'Not verified', pending: 'Pending', 'ready-to-finalize': 'Ready to complete verification', challenged: 'Challenged', verified: 'Verified member', rejected: 'Rejected', unavailable: 'Could not load the verification status.' };
    for (const [key, copy] of Object.entries(cases)) for (const route of ['', '/attest']) {
      state = key; fail = key === 'unavailable';
      await page.goto(`${url}/#/u/${address}${route}`); await page.locator('#main').getByText(copy, { exact: !fail }).first().waitFor();
      assert.equal(await page.locator('h1').textContent(), key === 'verified' ? 'Verified Keeper' : 'Pending applicant');
      assert.equal(await page.locator('.identity-pill').count(), fail ? 0 : 1);
      const tones = { none:'neutral', pending:'amber', 'ready-to-finalize':'blue', challenged:'rose', verified:'green', rejected:'neutral', unavailable:'neutral' };
      assert.equal(await page.locator(`.t-${tones[key]} > .identity-pill`).count(), fail ? 0 : 1);
      assert.equal(await page.locator('.identity-record a').count(), 0);
      assert.equal(await page.locator('#main button[type=submit]').count(), 0);
      if (process.env.HONEY_SCREENSHOT_DIR && ['pending', 'ready-to-finalize', 'verified'].includes(key)) for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height: 900 });
        if (await page.locator('html').getAttribute('data-theme') !== theme) await page.evaluate(choice => document.querySelector(`[data-theme-choice="${choice}"]`).click(), theme);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${key} ${route} ${width}`);
        fs.mkdirSync(process.env.HONEY_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: `${process.env.HONEY_SCREENSHOT_DIR}/${route ? 'attestation' : 'profile'}-${key}-${width}-${theme}.png`, fullPage: true });
      }
    }
    await page.goto(`${url}/#/u/0x3333333333333333333333333333333333333333`);
    await page.getByRole('heading', { name: '0x3333…3333' }).waitFor();
    assert.equal(await page.locator('.identity-heading p').getAttribute('title'), '0x3333333333333333333333333333333333333333');
    await page.unroute('**/api/networks'); await page.goto(url + '/#/u/wren.eth'); await page.reload();
    await page.getByRole('heading', { name: 'wren.eth', exact: true }).waitFor();
    await page.goto(url + '/#/u/meadow.eth/attest'); await page.getByRole('heading', { name: 'Apply for verification', exact: true }).waitFor();
    assert.deepEqual(errors, []); console.log('Identity browser states and fixture fallback passed');
  } finally { if (browser) await browser.close(); server.kill('SIGTERM'); }
})().catch(err => { console.error(err); process.exitCode = 1; });
