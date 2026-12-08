# App architecture

`bin/honey-web.mjs` selects the data source at startup and starts the loopback
HTTP server. The server owns request validation, Origin and Host checks,
concurrency, sessions, community content and browser assets.

The default source uses an in-process synthetic transport. An operator can
select an approved deployment with a manifest and RPC URL. The app maps
validated settings into its read profile, then uses the SDK to verify the
chain, checkpoint and contract bindings. The server accepts read requests
while verification is pending. Writes stay paused until verification
succeeds. Browser requests cannot choose an RPC or deployment.

History reads use the Honey subgraph where it covers the requested blocks.
RPC history scans share a bounded in-memory cache across request workers.
Cached ranges are checked against their end-block hash before reuse.

Queries compose SDK reads with app pagination, grouping and display data.
The browser gets the SDK's amount formatter through the declared package
export. Prepared wallet actions use the SDK for intent validation, simulation
and receipt checks. The browser checks its chain and checkpoint through the
connected wallet, then requests a fresh SDK check before asking the wallet
to submit. The wallet holds keys and authorizes signatures.

Community sessions use wallet message signatures. The app stores session
nonces, session identifiers and scoped agent tokens or their hashes for
community access. Chain-backed content uses a deployment-scoped atomic
snapshot. The default synthetic snapshot is in memory.

See [local operation](LOCAL_WEB.md) and the [extension contract](demo-seam.md).
