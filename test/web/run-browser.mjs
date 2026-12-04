import { spawn } from 'node:child_process';
import { mkdir, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

if (!process.env.CHROMIUM_PATH) throw Error('Set CHROMIUM_PATH to the Chromium executable.');
const output = process.env.HONEY_SCREENSHOT_DIR;
if (output) {
  if (!isAbsolute(output)) throw Error('Screenshot output must be an absolute directory outside the repository.');
  await mkdir(output, { recursive: true });
  const path = relative(await realpath('.'), await realpath(output));
  if (!path.startsWith('..' + sep) && path !== '..') throw Error('Screenshot output must be outside the repository.');
}
const scripts = (await readdir(new URL('.', import.meta.url))).filter(name => name !== 'run-browser.mjs' && /-browser(?:-smoke)?\.(?:cjs|mjs|ts)$/.test(name));
let failed = 0;
for (const name of scripts) {
  const status = await new Promise((done, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', resolve('test/web', name)], { stdio: 'inherit', env: { ...process.env, TZ: 'UTC' } });
    child.on('error', reject);
    child.on('exit', code => done(code));
  });
  console.log(`${status === 0 ? 'PASS' : 'FAIL'} ${name}`);
  if (status !== 0) failed++;
}
console.log(`${scripts.length - failed}/${scripts.length} browser suites passed.`);
process.exitCode = failed ? 1 : 0;
