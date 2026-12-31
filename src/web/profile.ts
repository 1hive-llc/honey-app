import { getAddress } from 'viem';
import { ONEHIVE, CELESTE, TOKENS } from '@1hive/honey-sdk/onehive/addresses';
import type { ChainId, HexAddress } from '@1hive/honey-sdk/onehive/schemas';

export const pageSize = 8;
export const indexedStates = ['active', 'cancelled', 'executed', 'challenged', 'disputed', 'rejected', 'settled'] as const;
export type IndexedState = typeof indexedStates[number];
import { validAddress, validId } from '@1hive/honey-sdk/web/profile';
export { QueryFailure, validAddress, validId, type Kind, type Area } from '@1hive/honey-sdk/web/profile';

export function parseProfile(input: Record<string, string | undefined>) {
  const chain = input.HONEY_WEB_CHAIN_ID || '100';
  if (!['100', '10200', '31337'].includes(chain)) throw new Error();
  const chainId = Number(chain) as ChainId;
  const rpcKey = {100: 'GNOSIS_RPC_URL', 10200: 'CHIADO_RPC_URL', 31337: 'FORK_RPC_URL'}[chainId];
  const rpcUrl = input[rpcKey];
  if (!rpcUrl) throw new Error();
  function endpoint(value: string) {
    const url = new URL(value);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) throw new Error();
    return value;
  }
  const env: Record<string, string> = { TSX_DISABLE_CACHE: '1' };
  for (const key of ['ONEHIVE_CONVICTION_VOTING', 'ONEHIVE_DISPUTABLE_VOTING', 'ONEHIVE_AGREEMENT']) {
    const value = input[key];
    if (value) {
      if (!validAddress(value)) throw new Error();
      env[key] = value;
    }
  }
  const dao = input.ONEHIVE_DAO_KERNEL || ONEHIVE.DAO_KERNEL;
  const adapter = input.HONEY_WEB_ADAPTER || undefined;
  if (!validAddress(dao) || (adapter && (!validAddress(adapter) || (chainId === 100 && adapter.toLowerCase() === CELESTE.COURT.toLowerCase())))) throw new Error();
  const logsRpcUrl = chainId === 100 && input.GNOSIS_LOGS_RPC_URL ? endpoint(input.GNOSIS_LOGS_RPC_URL) : endpoint(rpcUrl);
  const pageBlocks = input.GNOSIS_LOGS_PAGE_BLOCKS;
  if (pageBlocks !== undefined && (!/^[1-9]\d*$/.test(pageBlocks) || !Number.isSafeInteger(Number(pageBlocks)))) {
    throw Error('Invalid GNOSIS_LOGS_PAGE_BLOCKS');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(logsRpcUrl).hostname);
  const logsPageBlocks = pageBlocks === undefined ? (logsRpcUrl === rpcUrl && !loopback ? 10 : 2000) : Number(pageBlocks);
  const subgraph = input.HONEY_SUBGRAPH_URL ? endpoint(input.HONEY_SUBGRAPH_URL) : undefined;
  const graphPrefix = chainId === 100 ? 'GARDENS_GNOSIS' : chainId === 10200 ? 'GARDENS_CHIADO' : undefined;
  const graph = (graphPrefix && input[graphPrefix + '_SUBGRAPH_URL']) || input.GARDENS_SUBGRAPH_URL;
  if (graph) env.GARDENS_SUBGRAPH_URL = endpoint(graph);
  function ids(raw: string | undefined) {
    if (!raw?.trim()) return [];
    const values = raw.split(',').map(s => s.trim());
    if (values.length > 256 || !values.every(validId)) throw new Error();
    return [...new Set(values)];
  }
  const known = { proposals: ids(input.HONEY_WEB_PROPOSALS), votes: ids(input.HONEY_WEB_VOTES) };
  const indexed = Boolean(env.GARDENS_SUBGRAPH_URL);
  const source = known.proposals.length || known.votes.length ? 'known-ids' : indexed ? 'gardens' : 'none';
  const evidenceFromBlock = input.HONEY_WEB_ADAPTER_FROM_BLOCK || undefined;
  if (evidenceFromBlock !== undefined && (!adapter || !validId(evidenceFromBlock))) throw new Error();
  const jurySimulation = chainId === 31337 && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(rpcUrl).hostname);
  const appealKit = input.HONEY_WEB_APPEAL_KIT || undefined;
  if (appealKit && (!adapter || !validAddress(appealKit))) throw new Error();
  const stakeCore = input.HONEY_WEB_STAKE_CORE;
  const stakeCourtId = input.HONEY_WEB_STAKE_COURT_ID;
  if ((stakeCore !== undefined || stakeCourtId !== undefined) &&
      (!adapter || !stakeCore || !validAddress(stakeCore) || !stakeCourtId || !validId(stakeCourtId) ||
      BigInt(stakeCourtId) === 0n || BigInt(stakeCourtId) >= 2n ** 96n)) throw new Error();
  const stake = stakeCore && stakeCourtId ? { core: getAddress(stakeCore), courtId: stakeCourtId } : undefined;
  const honeyInput = input.HONEY_WEB_HONEY_TOKEN || TOKENS.HNY;
  if (!validAddress(honeyInput)) throw new Error('Invalid Honey token');
  const honey = getAddress(honeyInput);
  const checkpoint = input.HONEY_WEB_CHECKPOINT_BLOCK;
  const identityRegistry = input.HONEY_WEB_IDENTITY_REGISTRY;
  if (checkpoint !== undefined && !validId(checkpoint)) throw new Error('Invalid checkpoint block');
  if (identityRegistry !== undefined && !validAddress(identityRegistry)) throw new Error('Invalid identity registry');
  const contracts = { ...(env.ONEHIVE_AGREEMENT ? {agreement: getAddress(env.ONEHIVE_AGREEMENT)} : {}),
    ...(env.ONEHIVE_CONVICTION_VOTING ? {conviction: getAddress(env.ONEHIVE_CONVICTION_VOTING)} : {}),
    ...(env.ONEHIVE_DISPUTABLE_VOTING ? {decision: getAddress(env.ONEHIVE_DISPUTABLE_VOTING)} : {}) };
  return { contracts, verifiedTestDao: false as boolean, proposalFromBlock: undefined as string | undefined, subgraph, logsRpcUrl, logsPageBlocks, honey, checkpoint, identityRegistry: identityRegistry as HexAddress | undefined, stake, appealKit: appealKit ? getAddress(appealKit) : undefined, evidenceFromBlock, jurySimulation, chainId, dao, adapter: adapter as HexAddress | undefined, rpcUrl: endpoint(rpcUrl), env, known, source: source as typeof source | 'chain' } as const;
}
// Trusted jury-draw pin: never parsed from env/config here. Set only from verified privateMode.drawRng (31337 fork)
// or verifiedTestDaoDrawRng in preparePilot.verify() (chain-100 test-dao). Plain strings so workerData clones cleanly.
export type Profile = ReturnType<typeof parseProfile> & { readonly drawRng?: HexAddress; readonly drawRngCodeHash?: `0x${string}`;
  // First block after the verified operator fork pin. Set only by demo-server.ts privateModeProfile, never from env/config or a request.
  readonly localProposalFromBlock?: string };
