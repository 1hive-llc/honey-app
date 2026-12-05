# Honey App

Honey is a member web app for forum discussions, shared wiki pages, proposals,
Decisions, Keepers and Disputes.

## Start here

- **See it running:** [preview.1hive.org](https://preview.1hive.org) is the Honey app on a test DAO. It uses DEMOHNY, a test token with no value. Wallets that held HNY on 28 November 2026 received some; if yours didn't, ask in the 1Hive Discord.
- **Using an agent?** Point it at this repository and have it read [`.honey`](.honey) first. It lists the commands, checks and rules for working here.
- **Found a problem or have an idea?** [Open an issue](https://github.com/1hive-llc/honey-app/issues/new/choose) in this repository. Bugs, confusing wording and ideas are all welcome.
- **Want to change something?** Read [CONTRIBUTING.md](CONTRIBUTING.md). A pull request merges once CI passes. Changes to CI and repository rules also need a maintainer review (see [CODEOWNERS](.github/CODEOWNERS)).

## Start locally

Use Node.js 22 or later, npm and Git.

```sh
npm ci
npm start
```

Open the loopback URL printed by the server. The default app uses bundled,
synthetic content and chain responses. It needs no RPC, deployment manifest or
wallet. Community writes require a verified deployment. On-chain wallet
actions are unavailable for production deployments with the pinned SDK.

To select an approved deployment, supply both configuration inputs.

```sh
npm start -- --manifest "$HONEY_MANIFEST" --rpc-url "$HONEY_RPC_URL"
```

See [local operation](docs/LOCAL_WEB.md) for the manifest format and
[architecture](docs/ARCHITECTURE.md) for the verification and wallet boundaries.

## Demo branch

The demo entry point binds an operator-approved test DAO or a disposable
[local DAO](local-dao/README.md). It shares the app's wallet sessions,
community writes and content store. Plain `npm start` still opens the
offline synthetic app.

- [Deploy the preview](docs/DEPLOY.md) with a [test DAO manifest](docs/TEST_DAO_MANIFEST.md).
- [Run the local walkthrough](demo/START-HERE.md) and capture the five app views.
- [Seed the launch content](content/launch/README.md) into the stopped app's store.
  Use `npm run demo -- reset --data-dir "$COMMUNITY_DIR"` to clear a disposable
  community snapshot.

## Check a change

```sh
npm run check
npm run test:local-dao
npm run test:leaks
npm audit --audit-level=high --omit=dev
nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#chromium \
  -c sh -c 'CHROMIUM_PATH="$(command -v chromium)" npm run test:browser'
```

For screenshots, export `HONEY_SCREENSHOT_DIR` as an absolute directory
outside the checkout before running the browser suite. The suite covers
synthetic data and injected wallet responses.

Read the [contributor guide](.honey) and [security policy](SECURITY.md).
