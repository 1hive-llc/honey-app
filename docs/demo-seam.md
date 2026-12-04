# Preview extension

The default entry point composes a synthetic source or an operator-approved
deployment. A preview entry point can build its own verified
`AppDeployment` and pass it to `webServer` in `src/web/server.ts`.

- Supply the app read profile and runner from the adapter. Resolve deployment
  pins and checkpoint through SDK verification before supplying
  `verifiedBinding`. Use the same RPC for verification, reads and signing
  checks.
- Supply `available` to pause requests when your adapter loses verification.
  The server checks availability before dispatching API requests. The SDK
  checks the relevant target again when preparing a wallet action. The
  separate wallet checkpoint endpoint supports community sign-in even when
  the SDK refuses on-chain wallet actions.
- Register optional exact paths through `AppDeployment.routes`. Each
  `AppRoute` receives the validated request, parsed URL and origin. The server
  applies its Host, Origin and availability gates first. Registered POST
  routes require a verified binding and the configured Origin. Route handlers
  must validate method, query, body, session and standing for their own action.
- Provision optional launch content through the generic content store and an
  explicit operator command. Keep preview configuration and launch data with
  the preview entry point. The store and browser wallet flows are shared.

Test an adapter with synthetic pins and wallet responses before connecting
an approved deployment.
