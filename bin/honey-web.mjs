#!/usr/bin/env node
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';

const usage = 'Usage: npm start -- [--port PORT] [--manifest PATH --rpc-url URL]';
try {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: { manifest: { type: 'string' }, 'rpc-url': { type: 'string' }, port: { type: 'string' }, help: { type: 'boolean' } },
  });
  const port = values.port ?? '8787';
  if (new Set(tokens.map(token => token.name)).size !== tokens.length ||
      !/^(0|[1-9]\d{0,4})$/.test(port) || Number(port) > 65535 ||
      (values.help && tokens.length !== 1)) throw Error('Invalid startup options.');
  if (values.help) console.log(usage);
  else {
    const rpcUrl = values['rpc-url'];
    const manifest = values.manifest;
    if ((manifest !== undefined || rpcUrl !== undefined) && (!manifest || !rpcUrl)) {
      throw Error('Writes require both a deployment manifest and an RPC URL.');
    }
    const binding = manifest ? await loadDeployment(manifest, rpcUrl) : undefined;
    const { webServer, listen } = await tsImport('../src/web/server.ts', import.meta.url);
    if (binding) {
      const server = webServer(binding.profile, binding.run, 'profile', 20000, binding);
      await listen(server, Number(port));
      console.log('Honey · configured deployment · loopback port ' + server.address().port);
    } else {
      const { syntheticApp } = await tsImport('../src/web/synthetic-app.ts', import.meta.url);
      const { profile, run, fixtureTime } = syntheticApp();
      console.log('Honey · synthetic fixture · ' + await listen(webServer(profile, run, 'fixture', undefined, undefined, { fixtureTime }), Number(port)));
    }
  }
} catch (error) {
  const message = error instanceof Error && /^(Invalid startup|Writes require|Deployment verification)/.test(error.message)
    ? error.message : 'Could not start. Check the options, dependencies and available port.';
  console.error(message + '\n' + usage);
  process.exitCode = 1;
}

async function loadDeployment(path, rpcUrl) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    let manifest;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 65536) throw Error();
      manifest = JSON.parse(await file.readFile('utf8'));
    } finally {
      await file.close();
    }
    const { prepareApprovedDeployment } = await tsImport('../src/web/deployment-config.ts', import.meta.url);
    return prepareApprovedDeployment(manifest, rpcUrl);
  } catch {
    throw Error('Deployment verification failed. Writes are disabled. Review the manifest and RPC configuration.');
  }
}
