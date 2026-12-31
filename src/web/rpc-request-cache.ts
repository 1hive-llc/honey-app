import { createPublicClient, custom, type PublicClient } from 'viem';

const blockPinnedMethods = new Set([
  'eth_call',
  'eth_getCode',
  'eth_getStorageAt',
  'eth_simulateV1',
]);

const hexBlock = (value: unknown): value is string =>
  typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value);

/**
 * Wraps a PublicClient for the lifetime of a single HTTP request so repeated
 * identical immutable/block-pinned reads share one RPC call. Never caches
 * `latest`, `pending`, `safe`, `finalized`, or non-checkpoint block headers.
 */
export function scopedRpcClient(
  client: PublicClient,
  checkpointBlocks: readonly bigint[] = [],
): PublicClient {
  if (typeof client?.request !== 'function') return client;
  const checkpoints = new Set(checkpointBlocks.map(n => '0x' + n.toString(16)));
  const memo = new Map<string, Promise<unknown>>();
  const cacheKey = (method: string, params: unknown): string | undefined => {
    if (method === 'eth_chainId') return 'eth_chainId';
    if (!Array.isArray(params)) return undefined;
    try {
      if (method === 'eth_getBlockByNumber') {
        if (params[1] === false && typeof params[0] === 'string' && checkpoints.has(params[0].toLowerCase())) {
          return `eth_getBlockByNumber:${params[0].toLowerCase()}:false`;
        }
        return undefined;
      }
      if (blockPinnedMethods.has(method) && hexBlock(params[1])) {
        return `${method}:${JSON.stringify(params)}`;
      }
    } catch {
      return undefined;
    }
    return undefined;
  };
  return createPublicClient({
    transport: custom({
      request({ method, params }) {
        const key = cacheKey(method, params);
        if (!key) return client.request({ method, params } as never);
        const existing = memo.get(key);
        if (existing) return existing;
        const pending = Promise.resolve()
          .then(() => client.request({ method, params } as never))
          .catch(error => {
            if (memo.get(key) === pending) memo.delete(key);
            throw error;
          });
        memo.set(key, pending);
        return pending;
      },
    }, { retryCount: 0 }),
  });
}
