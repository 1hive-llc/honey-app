#!/usr/bin/env node
import { isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';

const usage = `Usage:
  npm run demo -- serve (--app-manifest PATH | --test-dao-manifest PATH) [--port PORT]
  npm run demo -- seed-content --data-dir DIR --author ADDRESS [--replace]
  npm run demo -- reset --data-dir DIR`;
const [command, ...args] = process.argv.slice(2);

function options(schema) {
  const { values, tokens } = parseArgs({ args, options: schema, tokens: true });
  if (new Set(tokens.map(token => token.name)).size !== tokens.length) throw Error('Duplicate option.');
  return values;
}

try {
  if (command === 'serve') {
    const values = options({ 'app-manifest': { type: 'string' }, 'test-dao-manifest': { type: 'string' }, port: { type: 'string' } });
    const port = values.port ?? '8787';
    const local = values['app-manifest'], pilot = values['test-dao-manifest'];
    if (Boolean(local) === Boolean(pilot) || !/^(0|[1-9]\d{0,4})$/.test(port) || Number(port) > 65535) throw Error('Select one manifest and a valid port.');
    const { openDemo, startDemo } = await tsImport('../src/web/demo-server.ts', import.meta.url);
    let binding;
    try { binding = await openDemo(local ?? pilot, Boolean(pilot)); }
    catch { throw Error('DAO verification failed. Check the manifest and RPC configuration.'); }
    try {
      const address = new URL(await startDemo(binding, Number(port)));
      console.log('Honey · configured DAO · loopback port ' + address.port);
    }
    catch { throw Error('Could not start the bound DAO app. Check the RPC, data directory and port.'); }
  } else if (command === 'seed-content' || command === 'reset') {
    const dirOption = { 'data-dir': { type: 'string' } };
    const values = options(command === 'reset' ? dirOption : { ...dirOption, author: { type: 'string' }, replace: { type: 'boolean' } });
    const dir = values['data-dir'];
    if (!dir || !isAbsolute(dir)) throw Error('Supply the absolute community state directory.');
    if (command === 'seed-content') {
      if (!values.author) throw Error('Supply the launch content author.');
      const { seedContent } = await tsImport('../src/web/seed-content.ts', import.meta.url);
      console.log(JSON.stringify(seedContent(dir, values.author, values.replace)));
    } else {
      const { resetContentStore } = await tsImport('../src/web/content-store.ts', import.meta.url);
      resetContentStore(dir);
      console.log('Community state reset.');
    }
  } else if (command === '--help' && args.length === 0) console.log(usage);
  else throw Error('Select a demo command.');
} catch (error) {
  console.error(error.message + '\n' + usage);
  process.exitCode = 1;
}
