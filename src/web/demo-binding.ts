import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createPublicClient, getAddress, http, type Hex, type PublicClient } from 'viem';
import { bindLocalForkDeployment } from '@1hive/honey-sdk/deployments';
import { forkReader, parseManifest, validateFork } from '@1hive/honey-sdk/manifest';
import { validateRpcUrl } from '@1hive/honey-sdk/onehive/clients/rpc-url';
import { parseTestDaoManifest, testDaoDeployment, testDaoReader, verifyTestDaoManifest } from '@1hive/honey-sdk/test-dao-manifest';
import { verifyCurrentForkBinding } from '@1hive/honey-sdk/web/shared-policy';
import { parseProfile } from './profile.js';
import { type AppRoute } from './server.js';

export async function readDemoManifest(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 65536) throw Error('Invalid manifest file.');
    return JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}

function rpc(url: string, local = false) {
  validateRpcUrl(url, local);
  if (new URL(url).protocol !== 'https:' && !local) validateRpcUrl(url, true);
  return createPublicClient({ transport: http(url, { timeout: 30000, retryCount: 0, fetchOptions: { redirect: 'error' } }) });
}

export async function bindPilot(input: unknown, rpcUrl: string, env: NodeJS.ProcessEnv = process.env, client: PublicClient = rpc(rpcUrl)) {
  const manifest = parseTestDaoManifest(input);
  // Establish the manifest's required pins before mapping profile settings.
  testDaoDeployment(manifest);
  const contracts = manifest.contracts;
  const profile = {
    ...parseProfile({
      HONEY_WEB_CHAIN_ID: '100', GNOSIS_RPC_URL: rpcUrl,
      ONEHIVE_DAO_KERNEL: contracts.Agreement!.proxy!.kernel,
      ONEHIVE_CONVICTION_VOTING: contracts.ConvictionVoting!.address,
      ONEHIVE_DISPUTABLE_VOTING: contracts.DecisionVoting!.address,
      ONEHIVE_AGREEMENT: contracts.Agreement!.address,
      HONEY_WEB_ADAPTER: manifest.agreementAdapter,
      HONEY_WEB_ADAPTER_FROM_BLOCK: String(manifest.court.adapterFromBlock),
      HONEY_WEB_STAKE_COURT_ID: String(manifest.court.keeperCourtId),
      HONEY_WEB_STAKE_CORE: contracts.KeeperCore!.address,
      HONEY_WEB_APPEAL_KIT: contracts.DisputeKit!.address,
      HONEY_WEB_HONEY_TOKEN: contracts.Honey!.address,
      HONEY_WEB_IDENTITY_REGISTRY: contracts.IdentityRegistry!.address,
      GNOSIS_LOGS_RPC_URL: env.GNOSIS_LOGS_RPC_URL,
      HONEY_SUBGRAPH_URL: env.HONEY_SUBGRAPH_URL,
    }),
    proposalFromBlock: String(manifest.sourceBlock.blockNumber),
    verifiedTestDao: true, jurySimulation: true, source: 'chain' as const,
  };
  const reader = testDaoReader(client);
  const verify = async () => verifyTestDaoManifest(manifest, reader, await client.getBlockNumber({ cacheTime: 0 }));
  const deployment = await verifyPilotStartup(verify);
  const verifiedBinding = { client, deployment };
  return {
    profile, verifiedBinding, routes: new Map<string, AppRoute>(),
    async verify() {
      const current = await verify();
      if (JSON.stringify(current.contracts) !== JSON.stringify(deployment.contracts)) throw Error('DAO binding changed.');
    },
  };
}

export async function bindLocalDemo(input: unknown, env: NodeJS.ProcessEnv = process.env) {
  if (env.HONEY_APP_PUBLIC_ORIGIN) throw Error('The local DAO can only serve a loopback app.');
  const manifest = parseManifest(input);
  if (manifest.kind !== 'local-fork' || manifest.chainId !== 31337) throw Error('A local DAO manifest is required.');
  const client = rpc(manifest.rpcUrl, true);
  const { appealKit } = await validateFork(manifest, () => forkReader(client));
  const contracts = manifest.contracts;
  if (env.HONEY_SUBGRAPH_URL) validateRpcUrl(env.HONEY_SUBGRAPH_URL, true);
  const profile = {
    ...parseProfile({
      HONEY_WEB_CHAIN_ID: '31337', FORK_RPC_URL: manifest.rpcUrl,
      ONEHIVE_DAO_KERNEL: contracts.Kernel,
      ONEHIVE_CONVICTION_VOTING: contracts.ConvictionVoting,
      ONEHIVE_DISPUTABLE_VOTING: contracts.DecisionVoting,
      ONEHIVE_AGREEMENT: contracts.Agreement,
      HONEY_WEB_ADAPTER: contracts.KlerosAgreementAdapter,
      HONEY_WEB_ADAPTER_FROM_BLOCK: String(manifest.court.adapterFromBlock),
      HONEY_WEB_STAKE_COURT_ID: String(manifest.court.keeperCourtId),
      HONEY_WEB_STAKE_CORE: contracts.KlerosCore,
      HONEY_WEB_APPEAL_KIT: appealKit,
      HONEY_WEB_HONEY_TOKEN: contracts.DemoHoney,
      HONEY_WEB_IDENTITY_REGISTRY: contracts.OptimisticIdentityRegistry,
      HONEY_WEB_PROPOSALS: manifest.seed.convictionProposalIds.join(','),
      HONEY_WEB_VOTES: manifest.seed.decisionVoteIds.join(','),
      HONEY_SUBGRAPH_URL: env.HONEY_SUBGRAPH_URL,
    }),
    source: 'chain' as const,
  };
  const deployment = await bindLocalForkDeployment({
    contracts: {
      Kernel: getAddress(contracts.Kernel), ConvictionVoting: getAddress(contracts.ConvictionVoting),
      DecisionVoting: getAddress(contracts.DecisionVoting), Agreement: getAddress(contracts.Agreement),
      DemoHoney: getAddress(contracts.DemoHoney), KlerosCore: getAddress(contracts.KlerosCore),
      KlerosAgreementAdapter: getAddress(contracts.KlerosAgreementAdapter), DisputeKit: getAddress(contracts.DisputeKit),
      OptimisticIdentityRegistry: getAddress(contracts.OptimisticIdentityRegistry),
    },
    checkpoint: { blockNumber: BigInt(manifest.seedCheckpoint.blockNumber), blockHash: manifest.seedCheckpoint.blockHash as Hex },
    sourceCheckpoint: { blockNumber: BigInt(manifest.sourceFork.blockNumber), blockHash: manifest.sourceFork.blockHash as Hex },
  }, client);
  const verifiedBinding = { client, deployment };
  const verify = () => verifyCurrentForkBinding(verifiedBinding);
  await verify();
  const routes = new Map<string, AppRoute>([
    ['/api/identity-actors', async ({ req, url }) => req.method === 'GET' && !url.search
      ? { status: 200, data: { actors: manifest.actors } }
      : { status: 400, data: { error: { code: 'invalid', message: 'Use GET without query parameters.' } } }],
  ]);
  return { profile, verifiedBinding, routes, verify };
}

export function rpcThrottled(error: unknown) {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const rpc = cause as Error & { status?: number; code?: number };
    if (rpc.status === 429 || rpc.code === 429 || rpc.code === -32005) return true;
  }
  return false;
}

async function verifyPilotStartup<T>(verify: () => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try { return await verify(); }
    catch (error) {
      if (!rpcThrottled(error) || attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}
