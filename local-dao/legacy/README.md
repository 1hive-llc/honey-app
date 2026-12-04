# Pinned local seed inputs

The JSON map lists the callable legacy ABIs. The seed verifies the legacy
app implementations against pinned Gnosis state. The checksums cover the
local inputs. The [Honey Protocol source and deployment inventory](https://github.com/1hive-llc/honey-protocol/blob/main/docs/gnosis-honey-v1.md)
links to the legacy upstreams.

The build fetches `@aragon/staking@0.3.2` from npm and verifies the package
SHA-512 before extracting StakingFactory to the ignored build cache. The
seed verifies the artifact SHA-256 before using it. The upstream package
declares GPL-3.0-or-later and includes source. See
[Aragon Staking](https://github.com/aragon/staking) for its source and license.
