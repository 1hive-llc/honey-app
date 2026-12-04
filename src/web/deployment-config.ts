import { createPublicClient, http, type PublicClient } from 'viem';
import { z } from 'zod';
import { deploymentReader, validateDeployment, verifyDeployment, type Deployment } from '@1hive/honey-sdk/deployments';
import { validateRpcUrl } from '@1hive/honey-sdk/onehive/clients/rpc-url';
import { parseProfile } from './profile.js';
import { workerRunner, type AppDeployment } from './server.js';

const address = z.custom<`0x${string}`>(x => typeof x === 'string' && /^0x[0-9a-fA-F]{40}$/.test(x));
const blockHash = z.custom<`0x${string}`>(x => typeof x === 'string' && /^0x[0-9a-fA-F]{64}$/.test(x));
const block = z.string().regex(/^(0|[1-9]\d{0,15})$/).refine(x => Number.isSafeInteger(Number(x)));
const checkpoint = z.strictObject({ blockNumber: block.transform(BigInt), blockHash });
const contract = z.strictObject({
  address,
  proxy: z.strictObject({ kernel: address, appId: blockHash, implementation: address }).optional(),
  uupsImplementation: address.optional(),
});
const configSchema = z.strictObject({
  version: z.literal(1),
  deployment: z.strictObject({
    label: z.literal('production'),
    chainId: z.union([z.literal(100), z.literal(10200)]),
    checkpoint,
    contracts: z.record(z.string(), contract),
    tokens: z.record(z.string(), address).optional(),
    agreementArbitrators: z.array(address).min(1).max(16),
    collateralSpender: address,
    agreementStakingFactory: address.optional(),
  }),
  dao: address,
  disputes: z.strictObject({
    adapter: address,
    fromBlock: block,
    keeperGroupId: block.optional(),
  }).optional(),
  indexUrl: z.string().optional(),
});

export async function bindApprovedDeployment(input: unknown, rpcUrl: string, injectedClient?: PublicClient): Promise<AppDeployment> {
  const config = configSchema.parse(input);
  const { deployment: raw, disputes } = config;
  const contracts = Object.fromEntries(Object.entries(raw.contracts).map(([name, pin]) => [
    name, { address: pin.address, ...pin.proxy && { proxy: pin.proxy }, ...pin.uupsImplementation && { uupsImplementation: pin.uupsImplementation } },
  ]));
  const deployment = {
    label: raw.label, chainId: raw.chainId, checkpoint: raw.checkpoint, contracts,
    agreementArbitrators: raw.agreementArbitrators, collateralSpender: raw.collateralSpender,
    ...raw.tokens && { tokens: raw.tokens },
    ...raw.agreementStakingFactory && { agreementStakingFactory: raw.agreementStakingFactory },
  } satisfies Deployment;
  validateDeployment(deployment);
  const { Agreement, DecisionVoting, ConvictionVoting, Honey, KeeperCore, DisputeKit, IdentityRegistry } = raw.contracts;
  if (!Agreement || !DecisionVoting || !ConvictionVoting || !Honey ||
      [Agreement, DecisionVoting, ConvictionVoting].some(pin => pin.proxy?.kernel.toLowerCase() !== config.dao.toLowerCase()) ||
      (disputes && !deployment.agreementArbitrators.some(address => address.toLowerCase() === disputes.adapter.toLowerCase())) ||
      (disputes?.keeperGroupId && (!KeeperCore || !DisputeKit))) throw Error('Incomplete app deployment');

  validateRpcUrl(rpcUrl);
  const { chainId } = deployment;
  const profile = {
    ...parseProfile({
      HONEY_WEB_CHAIN_ID: String(chainId),
      [chainId === 100 ? 'GNOSIS_RPC_URL' : 'CHIADO_RPC_URL']: rpcUrl,
      ONEHIVE_DAO_KERNEL: config.dao,
      ONEHIVE_AGREEMENT: Agreement.address,
      ONEHIVE_DISPUTABLE_VOTING: DecisionVoting.address,
      ONEHIVE_CONVICTION_VOTING: ConvictionVoting.address,
      HONEY_WEB_HONEY_TOKEN: Honey.address,
      HONEY_WEB_IDENTITY_REGISTRY: IdentityRegistry?.address,
      HONEY_WEB_ADAPTER: disputes?.adapter,
      HONEY_WEB_ADAPTER_FROM_BLOCK: disputes?.fromBlock,
      HONEY_WEB_STAKE_COURT_ID: disputes?.keeperGroupId,
      HONEY_WEB_STAKE_CORE: disputes?.keeperGroupId ? KeeperCore?.address : undefined,
      HONEY_WEB_APPEAL_KIT: disputes ? DisputeKit?.address : undefined,
      HONEY_SUBGRAPH_URL: config.indexUrl,
    }),
    source: 'chain' as const,
  };
  if (config.indexUrl) validateRpcUrl(config.indexUrl);
  const client = injectedClient ?? createPublicClient({ transport: http(rpcUrl, {
    retryCount: 0, timeout: 6000, fetchOptions: { redirect: 'error' },
  }) });
  const reader = deploymentReader(client);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const addresses = new Set([
    ...Object.values(deployment.contracts).map(pin => pin.address), ...deployment.agreementArbitrators,
    ...Object.values(raw.tokens ?? {}), ...raw.agreementStakingFactory ? [raw.agreementStakingFactory] : [],
  ]);
  for (const address of addresses) {
    const code = await client.getCode({ address, blockNumber });
    if (!code || code === '0x') throw Error('Missing deployment contract');
  }
  for (const pin of Object.values(deployment.contracts)) {
    await verifyDeployment(deployment, pin.address, blockNumber, reader);
  }
  return { profile, run: workerRunner(profile), verifiedBinding: { client, deployment } };
}
