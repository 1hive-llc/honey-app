import { workerData, parentPort } from 'node:worker_threads';
import { tsImport } from 'tsx/esm/api';

try {
  const { query, liveDependencies, QueryFailure } = await tsImport('./queries.ts', import.meta.url);
  const { profile, query: request } = workerData;
  const scans = new Map();
  let sequence = 0;
  parentPort.on('message', ({ id, data, code }) => {
    const reply = scans.get(id);
    if (!reply) return;
    scans.delete(id);
    if (code) reply.reject(new QueryFailure(code));
    else reply.resolve(data);
  });
  const scan = filter => new Promise((resolve, reject) => {
    const id = sequence++;
    scans.set(id, { resolve, reject });
    parentPort.postMessage({ scan: { id, filter } });
  });
  const countRpc = rpcMethod => parentPort.postMessage({ rpcMethod });
  try {
    const data = await query(profile, request, liveDependencies(profile, { scan, countRpc }));
    parentPort.postMessage({ ok: true, data });
  } catch (err) {
    parentPort.postMessage({ ok: false, code: err instanceof QueryFailure ? err.code : 'unavailable' });
  }
} catch {
  parentPort.postMessage({ ok: false, code: 'unavailable' });
}
