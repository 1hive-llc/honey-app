import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startApp } from './browser-server.mjs';

export const actor = '0x' + '33'.repeat(20);
export const other = '0x' + '55'.repeat(20);

export async function withSyntheticBrowser(options, run) {
  const server = await startApp(options);
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--disable-background-networking'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    await run({
      page,
      open: hash => page.goto(base + '/#/' + hash),
      api: async (path, data) => {
        const response = await page.request.fetch(base + '/api/' + path, {
          method: data === undefined ? 'GET' : 'POST',
          headers: { 'x-honey-read': '1', origin: base }, ...(data !== undefined && { data }),
        });
        assert.equal(response.status(), 200, path);
        return response.json();
      },
    });
  } finally {
    await browser.close();
    await new Promise(done => server.close(done));
  }
}
