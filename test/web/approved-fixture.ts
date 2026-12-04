import type { Address, Hex, PublicClient } from 'viem';
import type { Deployment } from '@1hive/honey-sdk/deployments';
import { profile } from './fixture.js';
import type { AppDeployment, Runner } from '../../src/web/server.js';

export const fixtureAddress = (id: number) => `0x${id.toString(16).padStart(40, '0')}` as Address;
export const checkpoint = { blockNumber: 42n, blockHash: `0x${'ab'.repeat(32)}` as Hex };
export const syntheticAddresses = { dao: fixtureAddress(100), registry: fixtureAddress(101), spender: fixtureAddress(102),
  conviction: fixtureAddress(103), decision: fixtureAddress(104), honey: fixtureAddress(105), adapter: fixtureAddress(106),
  factory: fixtureAddress(107), pool: fixtureAddress(108) };

export function syntheticDeployment(rpcUrl = profile.rpcUrl, run: Runner = async () => ({}), client = {} as PublicClient): AppDeployment & {
  verifiedBinding: { client: PublicClient; deployment: Deployment };
} {
  const addresses = syntheticAddresses;
  const pin = { kernel: addresses.dao, appId: checkpoint.blockHash, implementation: fixtureAddress(109) };
  const deployment: Deployment = {
    label: 'test-dao', chainId: 100, checkpoint, agreementArbitrators: [addresses.adapter],
    collateralSpender: addresses.spender, agreementStakingFactory: addresses.factory,
    contracts: {
      Agreement: { address: addresses.spender, proxy: pin },
      ConvictionVoting: { address: addresses.conviction, proxy: pin },
      DecisionVoting: { address: addresses.decision, proxy: pin },
      Honey: { address: addresses.honey },
      IdentityRegistry: { address: addresses.registry },
      AgreementStaking: { address: addresses.pool },
    },
  };
  return { profile: { ...profile, rpcUrl, chainId: 100, identityRegistry: addresses.registry }, run, verifiedBinding: { client, deployment } };
}
