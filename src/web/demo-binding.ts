import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createPublicClient, getAddress, http, type Hex, type PublicClient } from 'viem';
import { assertReviewedForkSource, bindLocalForkDeployment } from '@1hive/honey-sdk/deployments';
import { checkReader } from '@1hive/honey-sdk/check-reader';
import { forkReader, parseManifest, validateFork } from '@1hive/honey-sdk/manifest';
import { validateRpcUrl } from '@1hive/honey-sdk/onehive/clients/rpc-url';
import type { HexAddress } from '@1hive/honey-sdk/onehive/schemas';
import { parseTestDaoManifest, testDaoDeployment, testDaoReader, verifyTestDaoManifest } from '@1hive/honey-sdk/test-dao-manifest';
import { verifiedTestDaoDrawRng } from '@1hive/honey-sdk/web/draw-trust';
import { verifyCurrentForkBinding } from '@1hive/honey-sdk/web/shared-policy';
import { parseProfile } from './profile.js';
import { countedFetch, RpcMetrics } from './rpc-metrics.js';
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

function rpc(url: string, metrics: RpcMetrics, local = false) {
  validateRpcUrl(url, local);
  if (new URL(url).protocol !== 'https:' && !local) validateRpcUrl(url, true);
  return createPublicClient({ transport: http(url, { fetchFn: countedFetch(metrics.count), batch: { batchSize: 32, wait: 10 }, timeout: 30000, retryCount: 0, fetchOptions: { redirect: 'error' } }) });
}

export function preparePilot(input: unknown, rpcUrl: string, env: NodeJS.ProcessEnv = process.env, injectedClient?: PublicClient) {
  const manifest = parseTestDaoManifest(input);
  // Establish the manifest's required pins before mapping profile settings.
  testDaoDeployment(manifest);
  const metrics = new RpcMetrics();
  const client = rpc(rpcUrl, metrics);
  const verificationClient = injectedClient ?? client;
  if (env.HONEY_SUBGRAPH_URL) validateRpcUrl(env.HONEY_SUBGRAPH_URL);

  const contracts = manifest.contracts;
  const profile: ReturnType<typeof parseProfile> & { drawRng?: HexAddress; drawRngCodeHash?: Hex } = {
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
      GNOSIS_LOGS_PAGE_BLOCKS: env.GNOSIS_LOGS_PAGE_BLOCKS,
      HONEY_SUBGRAPH_URL: env.HONEY_SUBGRAPH_URL,
    }),
    proposalFromBlock: String(manifest.sourceBlock.blockNumber),
    verifiedTestDao: true, jurySimulation: true, source: 'chain' as const,
  };
  validateRpcUrl(profile.logsRpcUrl);
  const reader = testDaoReader(verificationClient);
  let verifiedBinding: { client: PublicClient; deployment: ReturnType<typeof testDaoDeployment>; publicCourt?: 'web' } | undefined;
  return {
    profile, metrics, routes: new Map<string, AppRoute>(),
    async verify() {
      try {
        const blockNumber = await verificationClient.getBlockNumber({ cacheTime: 0 });
        const current = await verifyTestDaoManifest(manifest, reader, blockNumber);
        if (verifiedBinding && JSON.stringify(current.contracts) !== JSON.stringify(verifiedBinding.deployment.contracts)) {
          throw Error('DAO binding changed.');
        }
        // Verify chain-100 test-dao draw RNG against the reviewed pin (never client or env).
        // Fail closed (omit pin and publicCourt) on any mismatch or read failure; rest of test-dao stays usable.
        const drawRng = await verifiedTestDaoDrawRng(current, checkReader(verificationClient, current), blockNumber);
        if (drawRng) {
          profile.drawRng = drawRng.address;
          profile.drawRngCodeHash = drawRng.codeHash;
        } else {
          delete profile.drawRng;
          delete profile.drawRngCodeHash;
        }
        return verifiedBinding = {
          client: verificationClient,
          deployment: verifiedBinding?.deployment ?? current,
          ...(drawRng ? { publicCourt: 'web' as const } : {}),
        };
      } catch (error) {
        delete profile.drawRng;
        delete profile.drawRngCodeHash;
        throw error;
      }
    },
  };
}

export function prepareLocalDemo(input: unknown, env: NodeJS.ProcessEnv = process.env) {
  if (env.HONEY_APP_PUBLIC_ORIGIN) throw Error('The local DAO can only serve a loopback app.');
  const manifest = parseManifest(input);
  if (manifest.kind !== 'local-fork' || manifest.chainId !== 31337) throw Error('A local DAO manifest is required.');
  const sourceCheckpoint = { blockNumber: BigInt(manifest.sourceFork.blockNumber), blockHash: manifest.sourceFork.blockHash as Hex };
  if (manifest.sourceFork.chainId !== 100 || manifest.seedCheckpoint.blockNumber < manifest.sourceFork.blockNumber) {
    throw Error('Invalid local fork source.');
  }
  assertReviewedForkSource(sourceCheckpoint);
  const metrics = new RpcMetrics();
  const client = rpc(manifest.rpcUrl, metrics, true);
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
      GNOSIS_LOGS_PAGE_BLOCKS: env.GNOSIS_LOGS_PAGE_BLOCKS,
      HONEY_WEB_HONEY_TOKEN: contracts.DemoHoney,
      HONEY_WEB_IDENTITY_REGISTRY: contracts.OptimisticIdentityRegistry,
      HONEY_WEB_PROPOSALS: manifest.seed.convictionProposalIds.join(','),
      HONEY_WEB_VOTES: manifest.seed.decisionVoteIds.join(','),
      HONEY_SUBGRAPH_URL: env.HONEY_SUBGRAPH_URL,
    }),
    source: 'chain' as const,
    appealKit: undefined as ReturnType<typeof parseProfile>['appealKit'],
  };
  let verifiedBinding: { client: PublicClient; deployment: Awaited<ReturnType<typeof bindLocalForkDeployment>> } | undefined;
  const verify = async () => {
    if (verifiedBinding) {
      await verifyCurrentForkBinding(verifiedBinding);
      return verifiedBinding;
    }
    const { appealKit } = await validateFork(manifest, () => forkReader(client));
    const deployment = await bindLocalForkDeployment({
      contracts: {
        Kernel: getAddress(contracts.Kernel), ConvictionVoting: getAddress(contracts.ConvictionVoting),
        DecisionVoting: getAddress(contracts.DecisionVoting), Agreement: getAddress(contracts.Agreement),
        DemoHoney: getAddress(contracts.DemoHoney), KlerosCore: getAddress(contracts.KlerosCore),
        KlerosAgreementAdapter: getAddress(contracts.KlerosAgreementAdapter), DisputeKit: getAddress(contracts.DisputeKit),
        OptimisticIdentityRegistry: getAddress(contracts.OptimisticIdentityRegistry),
      },
      checkpoint: { blockNumber: BigInt(manifest.seedCheckpoint.blockNumber), blockHash: manifest.seedCheckpoint.blockHash as Hex },
      sourceCheckpoint,
    }, client);
    const binding = { client, deployment };
    await verifyCurrentForkBinding(binding);
    // Appeal reads use the per-request runner and see this validated profile.
    profile.appealKit = appealKit ? getAddress(appealKit) : undefined;
    return verifiedBinding = binding;
  };
  const routes = new Map<string, AppRoute>([
    ['/api/identity-actors', async ({ req, url }) => req.method === 'GET' && !url.search
      ? { status: 200, data: { actors: manifest.actors } }
      : { status: 400, data: { error: { code: 'invalid', message: 'Use GET without query parameters.' } } }],
  ]);
  return { profile, metrics, routes, verify };
}
