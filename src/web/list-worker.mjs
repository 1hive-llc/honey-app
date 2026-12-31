// Only display lists use the cache. Transaction previews always use fresh reads.
import { workerData, parentPort } from 'node:worker_threads';
import { tsImport } from 'tsx/esm/api';
const { query, liveDependencies, QueryFailure } = await tsImport('./queries.ts', import.meta.url);
const profile = workerData;
const deps = liveDependencies(profile, {cacheDisplayMetadata:true});
const freshDeps = liveDependencies(profile, {batchRpc:true});
const displayOps = new Set(['list','decisions','decision','detail','keeper','keeper-cases','support-summary','account-proposals','own-challenges','identity','identity-bond','agreement-deposits','jury-inbox','appeal','settlement','action-deposit','decision-account','case-actions','jury','evidence']);
const displayBlockTtlMs = 12_000;
const cacheableDisplayOps = new Set(['list','identity','decisions','decision','detail','keeper','keeper-cases','jury']);
function isCacheableDisplay(request) {
  return cacheableDisplayOps.has(request.op);
}
function withDrawPin(drawPin) {
  return drawPin?.drawRng && drawPin?.drawRngCodeHash
    ? { ...profile, drawRng: drawPin.drawRng, drawRngCodeHash: drawPin.drawRngCodeHash }
    : profile;
}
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
async function currentBlock(minBlock = 0n) {
  if (observation && Date.now() - observedAt < displayBlockTtlMs && (minBlock === 0n || observation.number >= minBlock)) return observation;
  const block = await refreshBlock();
  if (minBlock > 0n && block.number < minBlock) return refreshBlock();
  return block;
}
let blockHash;
const entries = new Map();
async function read(request, drawPin) {
  const effectiveProfile = withDrawPin(drawPin);
  const useDisplayDeps = displayOps.has(request.op);
  if (!isCacheableDisplay(request)) return query(effectiveProfile, request, useDisplayDeps ? deps : freshDeps);
  const minBlock = request.indexFloor && /^\d+$/.test(String(request.indexFloor)) ? BigInt(request.indexFloor) : 0n;
  const block = await currentBlock(minBlock);
  if (minBlock > 0n && block.number < minBlock) return query(effectiveProfile, request, useDisplayDeps ? deps : freshDeps);
  if (blockHash !== block.hash) { entries.clear(); blockHash = block.hash; }
  const { indexFloor: _indexFloor, ...cacheableRequest } = request;
  const key = JSON.stringify(cacheableRequest);
  const hit = entries.get(key);
  if (hit) return hit;
  const pinned = { ...deps, client: { ...deps.client, getChainId: async () => profile.chainId, getBlockNumber: async () => block.number }, juryClock: n => n === block.number ? Promise.resolve(block.timestamp) : deps.juryClock(n) };
  const result = query(effectiveProfile, request, pinned);
  if (entries.size >= 64) entries.delete(entries.keys().next().value);
  entries.set(key, result);
  try {
    const data = await result;
    if (request.op === 'keeper' && request.reopen && data && data.stakingOpen === false && entries.get(key) === result) entries.delete(key);
    return data;
  } catch (error) { if (entries.get(key) === result) entries.delete(key); throw error; }
}
let active = 0;
parentPort.on('message', async ({ request, port, drawPin }) => {
  if (active >= 8) { port.postMessage({ error: true }); port.close(); return; }
  active++;
  try { port.postMessage({ data: await read(request, drawPin) }); }
  catch (error) { port.postMessage({error:error instanceof QueryFailure ? error.code : 'unavailable'}); }
  finally { active--; port.close(); }
});
await currentBlock();
setInterval(() => { void refreshBlock().catch(() => {}); }, 1500).unref();
parentPort.postMessage('ready');
