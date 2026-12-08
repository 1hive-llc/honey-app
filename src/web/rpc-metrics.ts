import type { Server } from 'node:http';

export type CountRpc = (method: string) => void;

// Only count known wire methods. Never retain request parameters or endpoint names.
const methods = new Set([
  'eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getBlockByHash',
  'eth_call', 'eth_getCode', 'eth_estimateGas', 'eth_getLogs', 'eth_getTransactionReceipt',
  'eth_getStorageAt', 'eth_getTransactionByHash', 'eth_simulateV1', 'debug_traceTransaction',
]);

export function countedFetch(count: CountRpc, request: typeof fetch = (...args) => fetch(...args)): typeof fetch {
  return (url, init) => {
    if (typeof init?.body === 'string') {
      const body = JSON.parse(init.body);
      for (const call of Array.isArray(body) ? body : [body]) {
        if (methods.has(call?.method)) count(call.method);
      }
    }
    return request(url, init);
  };
}

export class RpcMetrics {
  private readonly totals = new Map<string, number>();

  readonly count: CountRpc = method => {
    if (methods.has(method)) this.totals.set(method, (this.totals.get(method) ?? 0) + 1);
  };

  reportWith(server: Server, log: (message: string) => void = console.log) {
    const timer = setInterval(() => {
      const counts = [...this.totals].sort(([a], [b]) => a.localeCompare(b));
      log('Honey RPC calls (process totals) ' + JSON.stringify(Object.fromEntries(counts)));
    }, 600_000).unref();
    server.once('close', () => clearInterval(timer));
  }
}
