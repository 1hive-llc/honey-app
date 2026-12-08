import { serialize } from 'node:v8';
import { BlockNotFoundError, createPublicClient, http, type AbiEvent, type Address, type GetLogsParameters, type GetLogsReturnType, type Hex } from 'viem';
import { QueryFailure, type Profile } from './profile.js';
import { countedFetch, type CountRpc } from './rpc-metrics.js';

export const maxScanCalls = 64;
export const maxRequestLogCalls = 128;
const maxEntryBytes = 256 * 1024;

export type HistoryFilterFor<Event extends AbiEvent> = Pick<GetLogsParameters<Event, [Event], true>, 'args'> & {
  address: Address; event: Event; strict: true; fromBlock: bigint; toBlock: bigint;
};
export type HistoryLogs<Event extends AbiEvent> = GetLogsReturnType<Event, [Event], true, bigint, bigint>;
export type HistoryFilter = HistoryFilterFor<AbiEvent>;
export type HistoryScan = <Event extends AbiEvent>(filter: HistoryFilterFor<Event>) => Promise<HistoryLogs<Event>>;
type Budget = { remaining: number; signal?: AbortSignal };
type Range = { from: bigint; to: bigint };
type Entry = Range & { logs: HistoryLogs<AbiEvent>; hash: Hex };
type Pending = { work: Promise<HistoryLogs<AbiEvent>>; budgets: Set<Budget> };

// Limit decoded upstream bytes too (Content-Length can be missing or compressed).
export async function boundedFetch(input: RequestInfo | URL, init?: RequestInit) {
  const res = await fetch(input, { ...init, redirect: 'error' });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new QueryFailure('unavailable');
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 1024 * 1024) { await reader.cancel(); throw new QueryFailure('unavailable'); }
    chunks.push(value);
  }
  return new Response(Buffer.concat(chunks), { headers: { 'content-type': 'application/json' } });
}

export function createLogHistory(profile: Profile, count?: CountRpc) {
  const fetchFn = count ? countedFetch(count, boundedFetch) : boundedFetch;
  const options = { fetchFn, timeout: 6000, retryCount: 0 };
  const logs = createPublicClient({ transport: http(profile.logsRpcUrl, options) });
  const state = createPublicClient({ transport: http(profile.rpcUrl, options) });
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Pending>();
  let chainCheckedAt: number | undefined;
  let chainCheck: Promise<void> | undefined;

  async function checkChain() {
    if (profile.logsRpcUrl === profile.rpcUrl ||
        (chainCheckedAt !== undefined && Date.now() - chainCheckedAt < 30_000)) return;
    chainCheck ??= logs.getChainId().then(id => {
      if (id !== profile.chainId) throw new QueryFailure('wrong-chain');
      chainCheckedAt = Date.now();
    }).finally(() => { chainCheck = undefined; });
    await chainCheck;
  }

  const blockHash = async (blockNumber: bigint) => {
    try { return (await state.getBlock({ blockNumber })).hash; }
    catch (error) {
      if (error instanceof BlockNotFoundError) return null;
      throw error;
    }
  };
  async function scan(filter: HistoryFilter, key: string, budget: Budget, budgets: Set<Budget>) {
    const { fromBlock: from, toBlock: to } = filter;
    let cached = entries.get(key);
    if (cached && (cached.to + 1n < from || to + 1n < cached.from)) cached = undefined;
    if (cached && await blockHash(cached.to) !== cached.hash) {
      if (entries.get(key) === cached) entries.delete(key);
      cached = undefined;
    }
    const missing: Range[] = [];
    if (!cached) missing.push({ from, to });
    else {
      if (from < cached.from) missing.push({ from, to: cached.from - 1n });
      if (to > cached.to) missing.push({ from: cached.to + 1n, to });
    }

    const size = BigInt(profile.logsPageBlocks);
    const calls = missing.reduce((total, part) => total + (part.to - part.from + size) / size, 0n);
    if (calls > maxScanCalls || calls > budget.remaining) throw new QueryFailure('unavailable');
    budget.remaining -= Number(calls);

    if (!missing.length && cached) {
      return cached.logs.filter(log => log.blockNumber >= from && log.blockNumber <= to);
    }
    await checkChain();
    const end = cached && cached.to > to ? cached.to : to;
    const hash = await blockHash(end);
    if (!hash) throw new QueryFailure('unavailable');
    const result = [...cached?.logs ?? []];
    let bytes = serialize(result).byteLength;
    for (const part of missing) {
      for (let start = part.from; start <= part.to; start += size) {
        if ([...budgets].every(owner => owner.signal?.aborted)) throw new QueryFailure('unavailable');
        const pageEnd = start + size - 1n < part.to ? start + size - 1n : part.to;
        const page = await logs.getLogs<AbiEvent, [AbiEvent], true, bigint, bigint>({ ...filter, fromBlock: start, toBlock: pageEnd });
        bytes += serialize(page).byteLength;
        if (bytes > 1024 * 1024 || result.length + page.length > 1000 ||
            page.some(log => log.removed || log.blockNumber < start || log.blockNumber > pageEnd)) {
          throw new QueryFailure('unavailable');
        }
        result.push(...page);
      }
    }
    result.sort((a, b) => a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1);
    if (await blockHash(end) !== hash) throw new QueryFailure('unavailable');
    if (cached && await blockHash(cached.to) !== cached.hash) throw new QueryFailure('unavailable');
    if (bytes <= maxEntryBytes) {
      entries.delete(key);
      if (entries.size >= 64) entries.delete(entries.keys().next().value!);
      entries.set(key, { from: cached && cached.from < from ? cached.from : from, to: end, logs: result, hash });
    }
    return result.filter(log => log.blockNumber >= from && log.blockNumber <= to);
  }

  return (budget: Budget = { remaining: maxRequestLogCalls }): HistoryScan => <Event extends AbiEvent>(filter: HistoryFilterFor<Event>) => {
    if (filter.fromBlock > filter.toBlock) return Promise.resolve([]);
    const key = JSON.stringify([filter.address.toLowerCase(), filter.event, filter.args], (_key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value) ? value.toLowerCase() : value;
    });
    const range = JSON.stringify([key, String(filter.fromBlock), String(filter.toBlock)]);
    let active = pending.get(range);
    if (!active) {
      if (pending.size >= 32) return Promise.reject(new QueryFailure('unavailable'));
      const budgets = new Set([budget]);
      const work = scan(filter, key, budget, budgets).finally(() => pending.delete(range));
      active = { work, budgets };
      pending.set(range, active);
    } else {
      active.budgets.add(budget);
    }
    // The full ABI and indexed arguments are part of the cache key.
    return active.work as unknown as Promise<HistoryLogs<Event>>;
  };
}
