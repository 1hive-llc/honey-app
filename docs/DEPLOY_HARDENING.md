# Public preview hardening

Caddy accepts the configured HTTPS hostname and proxies to a loopback-only
app. It limits request sizes and read/write time and filters request URIs and
headers from logs, along with response headers. Preserve those filters when
adding a log sink. Restrict direct access to the origin to trusted proxies if
using a CDN. Replace the forwarded address at Caddy with the resolved client
address. The app checks the Host, Origin and forwarding boundary before
dispatch and applies per-client and service-wide request limits.

The app uses a dedicated account and a read-only release. Restrict the
environment files and operator manifests to the operators and services that
need them. Supply RPC credentials through deployment configuration. Keep
the index query, admin, status and IPFS ports on loopback. The Compose
services restart after host restarts unless they were stopped deliberately.

Sessions use HttpOnly, Secure, SameSite cookies on the public origin. Wallet
actions require the bound chain and checkpoint, and the SDK rechecks the
action's contract and calldata before it is offered and when the receipt is
read. The server holds the community store and session state. Browser
wallets retain responsibility for keys and approvals.

Validate Caddy configuration and check app and index access before cutover.
For a DAO recheck refusal, review the configured RPC and pins. For RPC
throttling, consult the provider and index freshness before changing the
configured budgets. Keep backups private and verify a restore before relying
on a new backup destination.
