// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Artifact build target for the local DAO seed.
import {KlerosCore} from "../vendor/kleros-v2/contracts/src/arbitration/KlerosCore.sol";
import {SortitionModule} from "../vendor/kleros-v2/contracts/src/arbitration/SortitionModule.sol";
import {DisputeKitClassic} from "../vendor/kleros-v2/contracts/src/arbitration/dispute-kits/DisputeKitClassic.sol";
import {BlockHashRNG} from "../vendor/kleros-v2/contracts/src/rng/BlockhashRNG.sol";
import {RatesConverter} from "../vendor/kleros-v2/contracts/src/arbitration/RatesConverter.sol";
import {UUPSProxy} from "../vendor/kleros-v2/contracts/src/proxy/UUPSProxy.sol";
import {HoneyStakeWeightStrategy} from "../vendor/kleros-v2/contracts/src/honey/HoneyStakeWeightStrategy.sol";
import {KlerosAgreementAdapter} from "./optimistic/KlerosAgreementAdapter.sol";
import {KlerosOptimisticArbitratorAdapter} from "./optimistic/KlerosOptimisticArbitratorAdapter.sol";
import {StakeRegistry} from "./staking/StakeRegistry.sol";
import {OptimisticIdentityRegistry} from "./identity/OptimisticIdentityRegistry.sol";
import {IdentityRegistryEligibility} from "./court/IdentityRegistryEligibility.sol";
