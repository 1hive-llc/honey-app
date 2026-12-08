# Test DAO manifest

The preview takes a version 1 JSON manifest from an explicit operator path.
Supply `GNOSIS_RPC_URL` in the process environment. The manifest carries
no RPC URL, credentials or signing keys. Keep the selected deployment outside
the release and review the pins before starting the service.

The structure consumed by the SDK is:

- `schemaVersion` is `1`, `kind` is `test-dao` and `chainId` is `100`.
- `sourceBlock` contains a numeric `blockNumber` and the 32-byte `blockHash`.
- `contracts` maps names to objects with an `address`. Required names include
  `Agreement`, `DecisionVoting`, `ConvictionVoting`, `Honey`, `KeeperCore`,
  `DisputeKit`, `IdentityRegistry`, `IdentityStakeRegistry` and
  `IdentityArbitrator`. Aragon app pins carry `proxy` with the shared
  `kernel`, the `appId` and the `implementation`. UUPS contract pins
  carry `uupsImplementation`.
- `tokens` maps token symbols to addresses and includes Honey.
  `collateralSpender` is Agreement. `agreementAdapter` is in
  `agreementArbitrators`. Pin `agreementStakingFactory` to enable the
  corresponding proposal creation path.
- `court` contains the numeric `keeperCourtId` and `adapterFromBlock`.
  The optional `discovery` object contains `convictionProposalIds` and
  `decisionVoteIds`.

```sh
npm run demo -- serve --test-dao-manifest "$HONEY_TEST_DAO_MANIFEST" --port "$HONEY_WEB_PORT"
```

The server listens while the SDK verifies the chain, source block hash,
bytecode, proxy pins, and Agreement arbitrator and staking bindings.
Writes stay paused until verification succeeds. The app rechecks every
minute. After a failure it retries after one minute, then doubles the
delay up to five minutes. Invalid arguments or manifest configuration
still stop startup. The SDK checks the relevant binding again during
wallet action preparation.

Preview uses the shared [RPC history settings](LOCAL_WEB.md#approved-deployment).
The list worker reads the chain tip on demand. Verification state changes
and ten-minute RPC totals by method are logged without endpoint details.
