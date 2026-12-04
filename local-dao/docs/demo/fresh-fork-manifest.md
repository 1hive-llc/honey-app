# Give the app a verified fresh-fork manifest

The seed runner records what it created. This producer independently reads the
same loopback RPC before giving anything to the web app. **It does not start,
deploy, sign, seed or modify a chain.** No snapshot of a real running DAO or
usable addresses are shipped here.

| Command | Output | Who can use it |
|---|---|---|
| `inventory` | `kind: fresh-fork-inventory`, including missing names | Contracts team. For deployment diagnostics. Use even if only the clone and Kernel are ready. |
| `web` | App schema v1, `kind: local-fork`, plus additive provenance | The demo app, after the complete seed is verified at one checkpoint. Refuses partial data rather than inventing a value. |

This is not the older `fork-read-checkpoint` replay of production addresses.
The chain must be **31337**, forked from the exact Gnosis block and hash in
[the pinned baseline](../../config/demo/source-pin.json). For this rehearsal the HNY
clone uses the block immediately before that Gnosis block as its parent
snapshot. Changing the source or snapshot is a reviewed configuration change.

## What the seed runner has to collect

The producer reads a JSON record and ABI files relative to it. Field types:

- `schemaVersion: 1`, `kind: "fresh-fork-seed-record"`, `protocolCommit`: full lowercase Git SHA of the checkout used by the runner.
- `checkpointBlock`, `checkpointHash`: local mined block after seeding. Save from a local receipt or canonical block read; never copy a predicted address or block hash from a script simulation.
- `deployments`: a map by the contract names below. Each record has `address`, `creationTx`, `abi` (relative path under `abi/` to a plain JSON ABI **array**), and `abiSha256` (lowercase hash of the exact file bytes). Keep ABI files alongside the seed record when sharing. These should be the callable implementation ABIs for proxies, not just proxy plumbing.
- For `web` also provide `keeperCourtId`; `actors` with addresses for `proposer`, `challenger`, `verifiedKeeper`, `pendingApplicant`; and `seed` with nonempty ID arrays `convictionProposalIds`, `decisionVoteIds`, `identityApplicationIds` and `linkedCase: {proposalId, agreementActionId, challengeId, coreDisputeId}`. IDs are JSON integers. Zero is a valid Decision or Core ID. A verified Keeper is not the pending applicant.

Required for a complete manifest: Kernel, ConvictionVoting, DecisionVoting,
Agreement, KlerosAgreementAdapter, KlerosCore, DisputeKit,
OptimisticIdentityRegistry, IdentityRegistryEligibility, DemoHoney, StakeRegistry.
Optional deployment records: ACL, Agent, HookedTokenManager, StakingFactory,
ContentChallengeManager, TopicStanding. An omitted optional deployment is
reported as `not-recorded`, never inferred from an unrelated module.

## Produce and independently check

Run against the *same* fork that provided the receipts, from `local-dao/`.
The RPC must be literal loopback HTTP with an explicit port; there is no public
RPC or environment fallback. Write to a temporary file and promote only on
success, keeping the final manifest beside `abi/`:

```sh
python3 -B scripts/demo-fork-manifest.py inventory run/seed-record.json --rpc $LOCAL_RPC
python3 -B scripts/demo-fork-manifest.py web run/seed-record.json --rpc $LOCAL_RPC \
  > run/manifest.next && mv run/manifest.next run/manifest.json
```

The producer checks the source and checkpoint hashes, successful canonical
creation receipt and inclusion, address and runtime code at creation and at
the checkpoint. For internally created apps, the node must support
`debug_traceTransaction` with `callTracer` and show a successful CREATE or
CREATE2 under successful ancestors. Matching a transaction destination or
spotting unrelated code is not enough. The three v1 app implementation
runtimes are compared to the pinned legacy implementations, not merely to
other proxy shells. `court.adapterFromBlock` comes from the adapter creation.

The full manifest also reads application Kernel/Agreement links, the specific
HNY clone and its bindings for governance and court, and the seeded
proposal → Agreement action/challenge → adapter → Core case and round's kit.
It checks the binding from the human court to its eligibility predicate and
identity/StakeRegistry, and reads a verified Keeper and a pending applicant at
that checkpoint. Creation blocks, block hashes, transaction hashes, ABI refs
and SHA-256 runtime digests remain in `deploymentEvidence.contracts`.
The v1 app parser strips additive metadata; read the raw JSON for the evidence
and the StakeRegistry. The declared Git revision and ABI file hashes identify
the supplied inputs, not a proof that compiling them reproduces all bytecode.

Pass the full output to the [demo app](../../../demo/START-HERE.md)
while that node is running. Regenerate the manifest after every reset.
The [synthetic tests](../../../.honey) check the producer using mock RPC
responses on loopback.
