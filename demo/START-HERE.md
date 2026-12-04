# Local walkthrough

Build and start the [local DAO](../local-dao/README.md) from a clean checkout.
Keep the local node running. Set `MANIFEST` to the emitted manifest path and
`HONEY_APP_DATA_DIR` to a new absolute data directory. Set `COMMUNITY_DIR` to
the `chain-31337-LOWERCASE_REGISTRY_ADDRESS` child directory using
`contracts.OptimisticIdentityRegistry` from the manifest. Use the local
proposer's public address as `LAUNCH_AUTHOR`.

```sh
npm ci
./demo.sh seed-content --data-dir "$COMMUNITY_DIR" --author "$LAUNCH_AUTHOR"
./demo.sh serve --app-manifest "$MANIFEST" --port 8787
```

Open the printed loopback app. Start with the feed and its pinned welcome
post. Open Disputes to follow the seeded case. Read **How support works** in
the wiki and open the first seeded proposal from the feed. The local manifest
lists the numeric proposal IDs. The profiles page links to the seeded
proposer, challenger, verified Keeper and pending applicant.

For a read-only capture of all five views at 1280 and 390 pixels, supply
`PROPOSAL_ID` from the generated manifest and an absolute output directory
outside the checkout.

```sh
nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#chromium -c \
  sh -c 'CHROMIUM_PATH="$(command -v chromium)" ./demo.sh capture --base "$1" --out "$2" --proposal "$3"' \
  sh http://127.0.0.1:8787 "$CAPTURE_DIR" "$PROPOSAL_ID"
```

Supply `--suffix old` and `--suffix new` when capturing two releases against
the same node and a copy of the same community snapshot. Optional
`HONEY_WALKTHROUGH_NOW_MS` fixes browser time in both captures. The supported
wallet journeys are available in the app with a disposable local wallet.
The capture command never connects a wallet.
