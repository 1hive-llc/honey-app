import { MessageChannel, Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { QueryFailure, type Profile } from './profile.js';
import type { CountRpc } from './rpc-metrics.js';
import type { Runner } from './server.js';

export async function pilotRunner(profile: Profile, fresh: Runner, countRpc: CountRpc) {
  const worker = new Worker(new URL('./list-worker.mjs', import.meta.url), {
    workerData: profile, env: profile.env, execArgv: [], stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 128 }
  });
  try {
    const [ready] = await once(worker, 'message');
    if (ready !== 'ready') throw Error('Could not initialize the read worker.');
  } catch (error) {
    await worker.terminate();
    throw error;
  }
  worker.on('message', ({ rpcMethod }) => countRpc(rpcMethod));
  worker.on('error', () => { /* Requests on an exited worker use the per-request runner. */ });
  const run: Runner = async (request, signal) => {
    if (!['list','decisions','decision','detail','keeper','keeper-cases','support-summary','account-proposals','own-challenges','identity','identity-bond','agreement-deposits','jury-inbox','stake','stake-preview','stake-allowance','identity-flow','conviction-preview','conviction-execute-preview','decision-preview','decision-execute-preview','case-actions','case-action-preview','keeper-collect-preview','keeper-queue-preview','keeper-reopen-preview','retrieve-preview','evidence','evidence-preview','jury','jury-preview','appeal','settlement','action-deposit','decision-account','challenge','challenge-preview','challenge-approval','escalation','escalation-preview','escalation-approval','settle-preview','preview'].includes(request.op)) return fresh(request, signal);
    if (worker.threadId === -1) return fresh(request, signal);
    signal.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    try {
      const reply = once(port1, 'message', { signal });
      const pinnedProfile = profile as Profile & { drawRng?: string; drawRngCodeHash?: string };
      const drawPin = pinnedProfile.drawRng && pinnedProfile.drawRngCodeHash
        ? { drawRng: pinnedProfile.drawRng, drawRngCodeHash: pinnedProfile.drawRngCodeHash }
        : null;
      worker.postMessage({ request, port: port2, drawPin }, [port2]);
      const [message] = await reply;
      if (message.error) throw new QueryFailure(message.error === true ? 'unavailable' : message.error);
      return message.data;
    } finally { port1.close(); }
  };
  return { run, close: () => worker.terminate() };
}
