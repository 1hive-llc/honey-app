# Fresh local Honey DAO

The seed launcher creates a disposable local DAO on Anvil chain 31337.
It uses a pinned archival Gnosis block as a read-only source for legacy
contracts. It sends transactions only to the owned loopback Anvil process
using disposable local accounts. The generated deployment includes a
funding proposal, a signal, a Decision, Keeper identities and a linked dispute.

From the repository root, with Python 3.10+, Node.js 22, npm, Git, Foundry
(`forge`, `anvil` and `cast`) and `lsof`:

```sh
./local-dao/seed.sh build
./local-dao/seed.sh --serve --output "$SEED_OUTPUT_DIR"
```

The build retrieves the pinned [Honey Protocol source](https://github.com/1hive-llc/honey-protocol)
and installs locked upstream dependencies. It may download Solidity 0.8.30
on first use. Set `HONEY_PROTOCOL_CHECKOUT` to an existing checkout of the
same pin to reuse it. The seed requires a clean tracked checkout and an
archival HTTPS RPC. Supply `--upstream` to select a different archive
origin without credentials.

Use the emitted manifest and RPC while the seed process is running. Stop
the process with Ctrl-C to shut down its node. Each run emits a fresh
manifest. The default timing profile is `session`. Use `--profile async`
for longer rehearsal windows. The optional `--wallet` accepts a disposable
wallet's public address and funds it on the local chain before the Decision
snapshot. Keep the fork RPC on loopback.

See the [walkthrough](../demo/START-HERE.md) and the
[manifest contract](docs/demo/fresh-fork-manifest.md).
