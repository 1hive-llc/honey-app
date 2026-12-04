import { bindLocalDemo, bindPilot, readDemoManifest, rpcThrottled } from './demo-binding.js';
import { pilotRunner } from './pilot-runner.js';
import { listen, webServer, workerRunner, type Runner } from './server.js';

type BoundDemo = Awaited<ReturnType<typeof bindPilot | typeof bindLocalDemo>>;

export async function openDemo(path: string, pilot: boolean) {
  const input = await readDemoManifest(path);
  if (!pilot) return bindLocalDemo(input);
  const rpcUrl = process.env.GNOSIS_RPC_URL;
  if (!rpcUrl) throw Error('GNOSIS_RPC_URL is required for the test DAO.');
  return bindPilot(input, rpcUrl);
}

export async function startDemo(binding: BoundDemo, port: number) {
  const fresh = workerRunner(binding.profile);
  const start = () => pilotRunner(binding.profile, fresh);
  let closeConnections: (() => void) | undefined;
  const monitor = monitorBinding(binding.verify, start, binding.verifiedBinding.deployment.label === 'test-dao',
    () => closeConnections?.());
  await monitor.start();
  if (!monitor.available()) throw Error('DAO verification is unavailable.');
  try {
    const server = webServer(binding.profile, monitor.run, 'profile', 20000, {
      ...binding, run: monitor.run, available: monitor.available,
    });
    closeConnections = () => server.closeAllConnections();
    server.once('close', () => { void monitor.close(); });
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => { server.close(); server.closeAllConnections(); });
    }
    return await listen(server, port);
  } catch (error) {
    await monitor.close();
    throw error;
  }
}

export function monitorBinding(verify: () => Promise<void>, start: () => ReturnType<typeof pilotRunner>, retainOnThrottle: boolean, onPause?: () => void) {
  let worker: Awaited<ReturnType<typeof start>> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  async function close() {
    closed = true;
    clearTimeout(timer);
    const previous = worker;
    worker = undefined;
    await previous?.close();
  }
  async function recheck(initial = false) {
    clearTimeout(timer);
    let delay = 30000;
    try {
      if (!initial) await verify();
      if (!worker && !closed) {
        const replacement = await start();
        if (closed) await replacement.close();
        else worker = replacement;
      }
    } catch (error) {
      delay = 5000;
      if (worker && !(retainOnThrottle && rpcThrottled(error))) {
        const previous = worker;
        worker = undefined;
        onPause?.();
        console.error('DAO verification failed. Requests are paused until the configured deployment verifies.');
        await previous.close();
      }
      if (initial) throw error;
    }
    if (!closed) timer = setTimeout(recheck, delay).unref();
  }
  return {
    start: () => recheck(true), recheck, close,
    available: () => worker !== undefined,
    run: (...args: Parameters<Runner>) => {
      if (!worker) return Promise.reject(Error('DAO verification is unavailable.'));
      return worker.run(...args);
    },
  };
}
