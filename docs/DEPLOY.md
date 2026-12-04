# Deploy the Honey preview

Use a reviewed revision of the `demo` branch, Node.js 22, Caddy and a
dedicated service account. To provide indexed reads, also install Docker
Compose and have the approved Honey subgraph revision available. Keep release
files read-only to the service account. Put configuration and writable
community state in separate operator-managed directories.

1. Install the release with `npm ci --omit=dev` using authorized SDK read access.
2. Prepare the [operator manifest](TEST_DAO_MANIFEST.md) and use
   [the app environment example](../deploy/honey-web.env.example) to configure the service.
3. Install [the service template](../deploy/honey-web.service) with your
   release, environment and data paths in place of the `/operator` paths.
   The service account needs read access to the manifest and write access
   to the data directory. Set `HONEY_APP_DATA_DIR` to the same directory
   allowed by `ReadWritePaths`.
4. To enable indexed reads, supply the ports, credentials and RPC in a
   protected file based on [the index environment example](../deploy/subgraph.env.example).
   Run `docker compose --project-name "$HONEY_COMPOSE_PROJECT" --env-file "$COMPOSE_ENV" -f deploy/compose.yaml up -d`.
   Publish the reviewed Honey subgraph following its release instructions,
   using the loopback IPFS and Graph Node admin endpoints. Set
   `HONEY_SUBGRAPH_URL` to the query endpoint. The app can fall back to RPC reads.
5. Supply `HONEY_PREVIEW_HOST`, `HONEY_WEB_PORT` and `HONEY_CADDY_TRUST_FILE`
   in Caddy's service environment. The trust file can be empty for direct TLS.
   If operating behind a CDN, configure Caddy to trust only your approved
   proxy ranges and configure the CDN to verify origin TLS. Match the app
   public origin to the Caddy site. Validate [the Caddyfile](../deploy/Caddyfile)
   with those variables before reloading.
6. Start the app service and open the configured HTTPS origin. Check the
   feed, Disputes, wiki and a proposal. Check `/api/networks` with the
   `X-Honey-Read: 1` header from the public origin and check
   `/api/index-status` when the index is configured.

The app starts after binding verification and pauses API requests if a later
check fails. Follow [the hardening notes](DEPLOY_HARDENING.md) when changing the
proxy or investigating an outage.

## Content and upgrades

Stop the app before using the seed and reset commands. The app stores content
under `$HONEY_APP_DATA_DIR/chain-CHAIN_ID-LOWERCASE_REGISTRY_ADDRESS`. Set
`COMMUNITY_DIR` to that exact directory, using the manifest's identity registry.

```sh
npm run demo -- seed-content --data-dir "$COMMUNITY_DIR" --author "$LAUNCH_AUTHOR"
```

Use the approved content author's public wallet address. Review the launch
catalog first. The command preserves existing seeded content by default.
`--replace` republishes changed entries as new revisions. The `reset` command
removes the community snapshot from the supplied directory.

For an upgrade from the previous preview app, point `HONEY_APP_DATA_DIR`
at the existing data directory. Set `HONEY_APP_PUBLIC_ORIGIN` and
`HONEY_APP_MODERATORS` to your existing origin and moderator settings.
The JSON snapshot format and per-chain directory naming are unchanged.
Keep the previous release and its environment available for rollback.
Back up state before upgrading and restore it if the rollback needs the
pre-upgrade state.

## Backup and restore

Stop the web app, leave the index database running and set
`HONEY_BACKUP_DATA_DIR`, `HONEY_BACKUP_COMPOSE_FILE`,
`HONEY_BACKUP_COMPOSE_ENV` and `HONEY_COMPOSE_PROJECT` to your installation.
Run `deploy/backup.sh "$BACKUP_PARENT"` with a pre-existing backup directory
outside the data directory. The script writes a private bundle containing
the community snapshot, a PostgreSQL dump and checksums. Configuration and
credentials need a separate protected backup.

To restore, verify `sha256sum -c SHA256SUMS` in the bundle, stop the app and
index writers, and restore the archive to an empty data directory with the
service account's ownership. Restore the database dump to an empty database
using `pg_restore --no-owner`. Restart the services and repeat the checks above.
