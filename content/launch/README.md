# Launch content

Seed the stopped app's DAO-specific state directory (the directory containing its `state.jsonl`). The app uses `HONEY_APP_DATA_DIR/chain-CHAINID-lowercaseIdentityRegistry`. A fresh directory may be seeded before the first start. Restart the app after seeding.

For the preview, set `HONEY_APP_DATA_DIR` to the same parent directory used by the web process and `TEST_DAO_MANIFEST` to its manifest path. Derive the target locally:

```sh
DAO_STORE_DIR=$(node --input-type=module -e '
  import {readFileSync} from "node:fs";
  import {join} from "node:path";
  const manifest = JSON.parse(readFileSync(process.env.TEST_DAO_MANIFEST, "utf8"));
  console.log(join(process.env.HONEY_APP_DATA_DIR,
    "chain-" + manifest.chainId + "-" + manifest.contracts.IdentityRegistry.address.toLowerCase()));
')
npm run demo -- seed-content --data-dir "$DAO_STORE_DIR" --author "$LAUNCH_AUTHOR"
```

The catalog orders wiki sections and pages and assigns permanent thread IDs. Each file starts with its title as a level-one heading. Existing entries are skipped on a normal rerun. Local edits require an explicit `--replace`, which records a new revision. Use the community wallet as the author.

The adapted 1hive.org Markdown comes from the public 1Hive/1hive.org repository at commit `cb3ee1f`. Pilot-specific pages describe the app and its bound DAO.
