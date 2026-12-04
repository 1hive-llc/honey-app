#!/usr/bin/env python3
"""Start and seed a disposable Honey DAO on our own local Anvil."""
import argparse
import json
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from bootstrap import Bootstrap, ROOT
from safety import Archive, OwnedAnvil, Rejected, require
from seed import seed


def interrupt(_signum, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="new directory for receipts, ABIs and manifest")
    parser.add_argument("--artifacts", type=Path, default=ROOT / "out")
    parser.add_argument("--staking-factory", type=Path, required=True)
    parser.add_argument("--abis", type=Path, required=True, help="JSON map of contract name to callable ABI file")
    parser.add_argument("--profile", choices=("session", "async"), default="session")
    parser.add_argument("--upstream", default="https://rpc.gnosischain.com")
    parser.add_argument("--wallet", help="optional disposable wallet PUBLIC address to fund before the mock vote")
    parser.add_argument("--serve", action="store_true", help="keep local runtime available until interrupted")
    args = parser.parse_args()
    archive = Archive(args.upstream)
    lockfile = args.abis.resolve(strict=True)
    abi_map = json.loads(lockfile.read_text())
    names = {"Kernel", "DemoHoney", "DecisionVoting", "Agreement", "ConvictionVoting"}
    require(names <= abi_map.keys(), "missing required callable ABIs")
    abi_paths = {name: (lockfile.parent / value).resolve(strict=True) for name, value in abi_map.items()}
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    status = subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT, text=True)
    require(not status, "commit tracked source changes before producing a manifest")
    config = json.loads((ROOT / "config/demo/timing.json").read_text())[args.profile]
    if args.output:
        out = args.output.resolve()
        out.mkdir(parents=True, exist_ok=False)
    else:
        parent = ROOT / "cache/local-runtime"
        parent.mkdir(parents=True, exist_ok=True)
        out = Path(tempfile.mkdtemp(prefix="seed-", dir=parent))
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGINT, interrupt)
    ready = False
    manifest = out / "manifest.json"
    try:
        with OwnedAnvil(archive, out) as runtime:
            evidence = Bootstrap(runtime, args.profile).run()
            record = seed(runtime, evidence, config, args.artifacts.resolve(strict=True),
                          args.staking_factory.resolve(strict=True), abi_paths, revision, wallet=args.wallet)
            # Separate process reconstructs the canonical provenance and checks app bindings.
            result = subprocess.run(
                [sys.executable, "-B", str(ROOT / "scripts/demo-fork-manifest.py"), "web", str(record),
                 "--rpc", runtime.url], capture_output=True, text=True, timeout=90,
            )
            if result.returncode:
                raise Rejected(f"manifest verification failed: {result.stderr.strip()[:800]}")
            with manifest.open("x") as stream:
                stream.write(result.stdout)
            ready = True
            print(json.dumps({"status": "serving" if args.serve else "verified-before-shutdown",
                              "manifest": str(manifest), "rpc": runtime.url, "block": runtime.head[0]}), flush=True)
            if args.serve:
                while runtime.process.poll() is None:
                    time.sleep(0.5)
                raise Rejected("owned node stopped")
    except KeyboardInterrupt:
        if not ready:
            raise
    finally:
        (out / "runtime-status.json").write_text(json.dumps(
            {"status": "stopped", "manifestWasVerified": ready, "manifestIsUsableNow": False}
        ) + "\n")
        if not ready:
            print(f"Full manifest not produced; local diagnostics: {out}", file=sys.stderr)

if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"Local seed failed: {error}", file=sys.stderr)
        sys.exit(1)
