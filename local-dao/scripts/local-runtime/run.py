#!/usr/bin/env python3
"""Isolated local bootstrap, evidence, and explicit serve lifetime."""
import argparse
import json
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from bootstrap import Bootstrap, ROOT, validate_evidence
from safety import Archive, OwnedAnvil, Rejected, require


def interrupted(signum, frame):
    raise KeyboardInterrupt


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for mode in ("bootstrap", "serve"):
        cmd = commands.add_parser(mode, help="start a fresh owned fork" + (" and stay alive" if mode == "serve" else " and stop after validation"))
        cmd.add_argument("--upstream", default="https://rpc.gnosischain.com", help="unauthenticated HTTPS archive origin")
        cmd.add_argument("--profile", choices=("session", "async"), default="session")
        cmd.add_argument("--output", type=Path, help="new directory; existing directories are rejected")
    check = commands.add_parser("validate", help="validate saved evidence integrity offline; does not attach/resume")
    check.add_argument("evidence", type=Path)
    test = commands.add_parser("test", help="run dedicated offline tests; --live also exercises bootstrap and shutdown")
    test.add_argument("--live", action="store_true")
    test.add_argument("--upstream", default="https://rpc.gnosischain.com")
    args = parser.parse_args(argv)
    if args.command == "test":
        status = subprocess.run([sys.executable, "-B", "-m", "unittest", "discover", "-s", str(ROOT / "test"),
                                 "-p", "local_runtime_test.py", "-v"]).returncode
        if status or not args.live:
            return status
        result = subprocess.run([sys.executable, "-B", str(Path(__file__).resolve()), "bootstrap",
                                 "--upstream", args.upstream], capture_output=True, text=True)
        sys.stdout.write(result.stdout)
        sys.stderr.write(result.stderr)
        if result.returncode:
            return result.returncode
        path = Path(json.loads(result.stdout)["evidence"])
        value = validate_evidence(json.loads(path.read_text()), path.parent)
        require(value["runtime"]["status"] == "stopped", "bootstrap did not stop its child")
        require(value["shutdown"]["exit_code"] is not None, "Anvil exit was not collected")
        print("Live bootstrap, evidence validation and child shutdown passed.")
        return 0
    if args.command == "validate":
        validate_evidence(json.loads(args.evidence.read_text()), args.evidence.parent)
        print("Evidence integrity valid; this is not a live runtime or independent chain attestation.")
        return 0

    archive = Archive(args.upstream)  # Validate arguments before creating files or starting a process.
    if args.output:
        output = args.output.resolve()
        output.mkdir(parents=True, exist_ok=False)
    else:
        parent = ROOT / "cache/local-runtime"
        parent.mkdir(parents=True, exist_ok=True)
        output = Path(tempfile.mkdtemp(prefix="run-", dir=parent))
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    evidence = None
    runtime = OwnedAnvil(archive, output)
    try:
        with runtime:
            evidence = Bootstrap(runtime, args.profile).run()
            if args.command == "serve":
                evidence["runtime"]["status"] = "serving"
                (output / "evidence.json").write_text(json.dumps(evidence, indent=2) + "\n")
                print(json.dumps({"status": "serving", "evidence": str(output / "evidence.json"),
                                  "rpc_url": runtime.url, "instance_id": runtime.instance}), flush=True)
                while runtime.process.poll() is None:
                    time.sleep(0.5)
                raise Rejected("owned Anvil exited during serve")
    except KeyboardInterrupt:
        if evidence is None or args.command != "serve":
            raise
    finally:
        # __enter__ and __exit__ also clean up; this covers interruption before context entry.
        runtime.close()
        if evidence is not None:
            evidence["runtime"]["status"] = "stopped"
            evidence["shutdown"] = {"exit_code": runtime.process.returncode}
            (output / "evidence.json").write_text(json.dumps(evidence, indent=2) + "\n")
        else:
            (output / "failure.json").write_text(json.dumps({"status": "failed", "evidence_emitted": False,
                "anvil_started": runtime.process is not None,
                "anvil_exit_code": runtime.process.returncode if runtime.process else None}) + "\n")
            print(f"No successful bootstrap evidence. Diagnostics: {output}", file=sys.stderr)
    print(json.dumps({"status": "stopped", "evidence": str(output / "evidence.json")}), flush=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("Interrupted; owned runtime stopped.", file=sys.stderr)
        sys.exit(130)
    except (Rejected, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f"Local bootstrap failed: {error}", file=sys.stderr)
        sys.exit(1)
