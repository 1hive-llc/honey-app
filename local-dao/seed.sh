#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
if [[ "${1:-}" == build ]]; then
  shift
  protocol_revision=03fcc07bc69353651ec234da3762bf3f8694a1a9
  mkdir -p cache
  protocol_repo=${HONEY_PROTOCOL_CHECKOUT:-"$PWD/cache/honey-protocol"}
  if [[ -z "${HONEY_PROTOCOL_CHECKOUT:-}" && ! -d "$protocol_repo/.git" ]]; then
    git clone --no-checkout https://github.com/1hive-llc/honey-protocol.git "$protocol_repo"
  fi
  git -C "$protocol_repo" archive "$protocol_revision" src | tar -xf -
  npm pack --ignore-scripts --pack-destination cache @aragon/staking@0.3.2
  printf '%s  %s\n' \
    ae141087ecb600522ae4a3f95def2fa466a2c433c5772313395c9f12c49afa8dfb5d13e07b347f9ae86a08643ca6fd3a74d4bb9a963ae73e8b2edff984290717 \
    cache/aragon-staking-0.3.2.tgz | sha512sum -c
  tar -xOf cache/aragon-staking-0.3.2.tgz package/build/contracts/StakingFactory.json > cache/StakingFactory.json
  npm --prefix vendor/kleros-v2 ci --ignore-scripts
  exec forge build src/DemoRuntimeBuild.sol "$@"
fi
exec python3 -B scripts/local-runtime/seed_run.py --abis legacy/abis.json --staking-factory cache/StakingFactory.json "$@"
