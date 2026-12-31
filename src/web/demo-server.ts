import { prepareLocalDemo, preparePilot, readDemoManifest } from './demo-binding.js';
import { pilotRunner } from './pilot-runner.js';
import { listen, webServer, workerRunner } from './server.js';

type Demo = Awaited<ReturnType<typeof openDemo>>;

export async function openDemo(path: string, pilot: boolean) {
  const input = await readDemoManifest(path);
  if (!pilot) return prepareLocalDemo(input);
  const rpcUrl = process.env.GNOSIS_RPC_URL;
  if (!rpcUrl) throw Error('GNOSIS_RPC_URL is required for the test DAO.');
  return preparePilot(input, rpcUrl);
}

export async function createDemoServer(binding: Demo) {
  const fresh = workerRunner(binding.profile, binding.metrics);
  const worker = await pilotRunner(binding.profile, fresh, binding.metrics.count);
  try {
    const server = webServer(binding.profile, worker.run, 'profile', 20000, {
      ...binding, run: worker.run, reverify: true,
    }, { standingCacheTtlMs: 30_000, indexStatusCacheTtlMs: 10_000, checkCacheTtlMs: 6_000 });
    server.once('close', () => { void worker.close(); });
    return server;
  } catch (error) {
    await worker.close();
    throw error;
  }
}

export async function startDemo(binding: Demo, port: number) {
  const server = await createDemoServer(binding);
  const stop = () => { server.close(); server.closeAllConnections(); };
  try {
    const url = await listen(server, port);
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, stop);
    server.once('close', () => {
      for (const signal of ['SIGTERM', 'SIGINT'] as const) process.off(signal, stop);
    });
    return url;
  } catch (error) {
    stop();
    throw error;
  }
}
