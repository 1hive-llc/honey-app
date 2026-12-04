// Only display lists use the cache. Transaction previews always use fresh reads.
import { workerData, parentPort } from 'node:worker_threads';
import { tsImport } from 'tsx/esm/api';
const { query, liveDependencies, QueryFailure } = await tsImport('./queries.ts', import.meta.url);
const profile = workerData;
const deps = liveDependencies(profile, {cacheDisplayMetadata:true});
const freshDeps = liveDependencies(profile);
const displayOps = new Set(['list','decisions','detail','support-summary','account-proposals','own-challenges','identity','identity-bond','agreement-deposits','jury-inbox']);
let observation, pending, observedAt = 0;
function refreshBlock() {
  if (!pending) {
    pending = Promise.all([deps.client.getChainId(), deps.stake.block()]).then(([chainId, block]) => {
      if (chainId !== profile.chainId || !block.hash || block.number === null) throw Error('Invalid observation');
      observation = block;
      observedAt = Date.now();
      return block;
    }).catch(error => { observation = undefined; throw error; }).finally(() => { pending = undefined; });
  }
  return pending;
}
function currentBlock() {
  return observation && Date.now() - observedAt < 2500 ? observation : refreshBlock();
}
let blockHash;
const entries = new Map();
async function read(request) {
  if (!['list', 'decisions'].includes(request.op)) return query(profile,request,displayOps.has(request.op) ? deps : freshDeps);
  const block = await currentBlock();
  if (blockHash !== block.hash) { entries.clear(); blockHash = block.hash; }
  const key = JSON.stringify(request);
  const hit = entries.get(key);
  if (hit) return hit;
  const pinned = { ...deps, client: { ...deps.client, getChainId: async () => profile.chainId, getBlockNumber: async () => block.number }, juryClock: n => n === block.number ? Promise.resolve(block.timestamp) : deps.juryClock(n) };
  const result = query(profile, request, pinned);
  if (entries.size >= 64) entries.delete(entries.keys().next().value);
  entries.set(key, result);
  try { return await result; } catch (error) { if (entries.get(key) === result) entries.delete(key); throw error; }
}
let active = 0;
parentPort.on('message', async ({ request, port }) => {
  if (active >= 8) { port.postMessage({ error: true }); port.close(); return; }
  active++;
  try { port.postMessage({ data: await read(request) }); }
  catch (error) { port.postMessage({error:error instanceof QueryFailure ? error.code : 'unavailable'}); }
  finally { active--; port.close(); }
});
await currentBlock();
setInterval(() => { void refreshBlock().catch(() => {}); }, 1500).unref();
parentPort.postMessage('ready');
