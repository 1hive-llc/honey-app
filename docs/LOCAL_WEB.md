# Local operation

`npm start` binds to loopback, prints the URL and serves the synthetic
fixture. Use `npm start -- --port 0` to choose a free port. The synthetic
source offers read-only community pages and simulated protocol previews.

## Approved deployment

Use `npm start -- --manifest "$HONEY_MANIFEST" --rpc-url "$HONEY_RPC_URL"`.
The operator chooses an approved version 1 JSON manifest and a matching
HTTPS or loopback HTTP RPC. Startup diagnostics omit the configured path,
URL and RPC error body. An invalid manifest still stops startup. A failed
RPC verification leaves the app serving reads with writes paused. The
server retries after one minute, then doubles the delay up to five minutes.
It logs verification state changes and cumulative RPC counts by method
every ten minutes.

| Field | JSON shape |
| --- | --- |
| `version` | `1` |
| `dao` | DAO kernel address |
| `deployment.label` | `"production"` |
| `deployment.chainId` | `100` or `10200` |
| `deployment.checkpoint` | Object with a decimal string `blockNumber` and a 32-byte hex `blockHash` |
| `deployment.contracts` | SDK contract names mapped to pins. Include `Agreement`, `ConvictionVoting`, `DecisionVoting` and `Honey`. A pin has an `address` and the SDK-required `proxy` or `uupsImplementation` when applicable. |
| `deployment.agreementArbitrators` | Array of approved Agreement arbitrator addresses |
| `deployment.collateralSpender` | Address of the pinned collateral spender |
| `deployment.tokens`, `deployment.agreementStakingFactory` | Optional SDK token address mapping and staking factory address |
| `disputes` | Optional object with the approved `adapter`, decimal string `fromBlock` and optional decimal string `keeperGroupId` |
| `indexUrl` | Optional compatible deployment index URL |

An Aragon `proxy` pin has `kernel`, `appId` and `implementation` fields.
The three required Aragon apps must use the configured DAO kernel.
Pin `IdentityRegistry` to enable community writes and identity reads.
On-chain wallet actions stay disabled for production deployments with the
pinned SDK.
A Keeper group requires pinned `KeeperCore` and `DisputeKit` contracts.

The manifest's `indexUrl` takes precedence over `HONEY_SUBGRAPH_URL`.
The Honey index supplies proposal creation, support changes, challenge
events, and Decision creation and execution. If the SDK cannot validate
an indexed response, these reads can use bounded event scans. For support
and challenge histories, a healthy index that trails the requested block
uses RPC only for the uncovered tail. Party evidence and Keeper period,
ballot, and settlement reward events use RPC. Current votes and other
current state still come from contract reads.

On Gnosis, `GNOSIS_LOGS_RPC_URL` optionally selects a separate RPC for logs.
`GNOSIS_LOGS_PAGE_BLOCKS` sets the maximum blocks per log call as a positive
integer. It defaults to 2,000 with a separate RPC or on loopback, and 10
with a shared remote RPC. Each event scan is limited to 64 log calls and
each web request to 128. History that exceeds a limit is unavailable.
The server reuses completed in-memory ranges while their block hashes
still match and shares simultaneous identical scans.

Set `HONEY_APP_DATA_DIR` to an operator-owned directory to persist content
across restarts. For a local HTTPS reverse proxy, set `HONEY_APP_PUBLIC_ORIGIN`
to the exact HTTPS origin and forward one client IP from loopback. When
configured, `HONEY_APP_MODERATORS` lists comma-delimited member addresses
whose moderation calls also require verified standing.

## WalletConnect

Set `HONEY_WALLETCONNECT_PROJECT_ID` to enable WalletConnect for deployments
with wallet sign-in or actions. Use the public Honey origin in the
WalletConnect project settings and in `HONEY_APP_PUBLIC_ORIGIN`.

Choose **Sign in**, then **WalletConnect**. Scan the QR code with your wallet
app or choose **Open wallet** on a phone. Approve sign-in and transaction
requests in the wallet. Sign out in Honey to end the WalletConnect session.

When a project ID is configured, the server builds the pinned provider and
QR dependency into an in-memory module at startup. The browser loads it
on demand from Honey. Production installs can use
`npm ci --omit=dev --ignore-scripts`.
