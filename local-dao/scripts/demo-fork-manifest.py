#!/usr/bin/env python3
"""Read-only producer for fresh local Honey fork inventory and web manifests."""
import argparse
import hashlib
import http.client
import json
import pathlib
import re
import sys
from urllib.parse import urlsplit

BASE = pathlib.Path(__file__).resolve().parents[1]
REFERENCE = json.loads((BASE / "config/demo/source-pin.json").read_text())
PIN = REFERENCE["block"]
PARENT_HNY = "0x71850b7e9ee3f13ab46d67167341e4bdc905eef9"
REQUIRED = (
    "Kernel", "ConvictionVoting", "DecisionVoting", "Agreement", "KlerosAgreementAdapter",
    "KlerosCore", "DisputeKit", "OptimisticIdentityRegistry", "IdentityRegistryEligibility",
    "DemoHoney", "StakeRegistry",
)
OPTIONAL = ("ACL", "Agent", "HookedTokenManager", "StakingFactory", "ContentChallengeManager", "TopicStanding")
MAX_SAFE = (1 << 53) - 1
SOURCES = REFERENCE["implementations"]
LEGACY = {"DecisionVoting": "decision", "ConvictionVoting": "conviction", "Agreement": "agreement"}



def need(ok, message):
    if not ok:
        raise ValueError(message)


def number(v):
    need(type(v) is int and 0 <= v <= MAX_SAFE, "expected nonnegative JS-safe integer")
    return v


def hexdigest(v, digits):
    need(isinstance(v, str) and re.fullmatch("0x[0-9a-fA-F]{%d}" % digits, v), "invalid hex identifier")
    need(int(v, 16) != 0, "zero identifier")
    return v.lower()


def address(v):
    return hexdigest(v, 40)


def hash32(v):
    return hexdigest(v, 64)


def quantity(v):
    need(isinstance(v, str) and re.fullmatch(r"0x(0|[1-9a-fA-F][0-9a-fA-F]*)", v),
         "invalid RPC quantity")
    return int(v, 16)


def word_list(data):
    need(isinstance(data, str) and re.fullmatch(r"0x(?:[0-9a-fA-F]{64})+", data),
         "invalid ABI words")
    return [int(data[i:i + 64], 16) for i in range(2, len(data), 64)]


class ReadRPC:
    """No proxy discovery, redirects, DNS for non-loopback hosts, writes or key material."""
    def __init__(self, endpoint):
        url = urlsplit(endpoint)
        need(url.scheme == "http" and url.hostname in ("127.0.0.1", "::1") and
             url.username is None and url.password is None and url.path in ("", "/") and
             not url.query and not url.fragment and url.port, "use literal loopback HTTP and explicit port")
        self.host, self.port = url.hostname, url.port

    def __call__(self, method, args):
        need(method in {"eth_chainId", "eth_getBlockByNumber", "eth_getTransactionReceipt",
                        "debug_traceTransaction", "eth_getCode", "eth_call"}, "not a read method")
        con = http.client.HTTPConnection(self.host, self.port, timeout=20)
        try:
            con.request("POST", "/", json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": args}),
                        {"Content-Type": "application/json"})
            res = con.getresponse()
            need(res.status == 200, f"{method}: HTTP {res.status}")
            payload = res.read(16 * 1024 * 1024 + 1)
            need(len(payload) <= 16 * 1024 * 1024, f"{method}: response too large")
            reply = json.loads(payload)
            need(reply.get("id") == 1 and "result" in reply and not reply.get("error"), f"{method}: no RPC result")
            return reply["result"]
        finally:
            con.close()


def block(rpc, height):
    b = rpc("eth_getBlockByNumber", [hex(height), False])
    need(b and quantity(b["number"]) == height, f"missing or wrong block {height}")
    return hash32(b["hash"]), quantity(b["timestamp"]), b["transactions"]


def created(frame, dest):
    if not isinstance(frame, dict) or frame.get("error"):
        return False
    if frame.get("type") in ("CREATE", "CREATE2") and (frame.get("to") or "").lower() == dest:
        return True
    return any(created(child, dest) for child in frame.get("calls", []))


def abi_ref(root, spec):
    ref = pathlib.PurePosixPath(spec["abi"])
    need(not ref.is_absolute() and ".." not in ref.parts and ref.parts[:1] == ("abi",)
         and ref.suffix == ".json", "expected bundled abi/NAME.json")
    p = (root / ref).resolve()
    need(root.resolve() in p.parents, "ABI path escapes bundle")
    raw = p.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    need(digest == spec["abiSha256"], f"ABI file digest mismatch: {ref}")
    abi = json.loads(raw)
    need(isinstance(abi, list) and abi and all(isinstance(item, dict) and "type" in item for item in abi),
         "expected non-empty ABI array")
    return {"path": str(ref), "sha256": digest}


def code_at(rpc, addr, height):
    raw = rpc("eth_getCode", [addr, hex(height)])
    need(isinstance(raw, str) and re.fullmatch(r"0x(?:[0-9a-fA-F]{2})*", raw), "invalid getCode data")
    return bytes.fromhex(raw[2:])


def deployment(rpc, name, spec, root, head):
    addr, tx = address(spec["address"]), hash32(spec["creationTx"])
    rc = rpc("eth_getTransactionReceipt", [tx])
    need(isinstance(rc, dict) and hash32(rc["transactionHash"]) == tx and quantity(rc["status"]) == 1,
         f"{name}: missing or failed creation receipt")
    height = quantity(rc["blockNumber"])
    need(PIN["number"] < height <= head, f"{name}: deployment outside local fork interval")
    bh, _, transactions = block(rpc, height)
    need(hash32(rc["blockHash"]) == bh and tx in [t.lower() for t in transactions], f"{name}: orphan receipt")
    if rc.get("contractAddress") and address(rc["contractAddress"]) == addr:
        proof = "receipt.contractAddress"
    else:
        trace = rpc("debug_traceTransaction", [tx, {"tracer": "callTracer"}])
        need(created(trace, addr), f"{name}: no successful CREATE for this address in this receipt")
        proof = "callTracer.create"
    need(not code_at(rpc, addr, height - 1), f"{name}: contract already existed before receipt")
    code = code_at(rpc, addr, height)
    need(code and code_at(rpc, addr, head) == code, f"{name}: missing or changed runtime at checkpoint")
    evidence = {"address": addr, "abiRef": abi_ref(root, spec), "creationTx": tx, "creationBlock": height,
                "creationBlockHash": bh, "creationProof": proof, "runtimeSha256": hashlib.sha256(code).hexdigest()}
    if name in LEGACY:
        implementation, = word_list(rpc("eth_call", [{"to": addr, "data": "0x5c60da1b"}, hex(head)]))
        impl = address(f"0x{implementation:040x}")
        reference = SOURCES[LEGACY[name]]
        implcode = code_at(rpc, impl, head)
        need(implcode and implcode == code_at(rpc, reference, PIN["number"]),
             f"{name}: implementation runtime differs from the pinned legacy base")
        evidence["proxyImplementation"] = {"address": impl, "reference": reference,
                                           "runtimeSha256": hashlib.sha256(implcode).hexdigest()}
    return evidence


# Selectors from the pinned legacy application and candidate court/identity ABIs.
SELECT = dict(kernel="d4aae0c4", getAgreement="bca60cf5", stakeToken="51ed6a30", token="fc0c546a",
              requestToken="4d7ec628", courts="1f5a0dd2", core="f2f4eb26", agreement="7db3a946", honey="36b2c4b2", pinakion="fbf405b0",
              parentToken="80a54001", parentSnapShotBlock="c5bcc4f1", identityRegistry="134e18f4",
              stakeRegistry="68304835", humanCourtId="2d9e46f2", isVerified="b9209e33", isEligible="7fe3b948",
              latestApplicationOf="85399e2a", applications="dfefadff", getProposal="c7f758a8", getAction="b6e76873",
              getChallenge="1bdd4b74", getSetting="40b43701", agreementDisputeByCore="6ac7f93f",
              disputes="564a565d", votesLength="de4f6347", getNumberOfRounds="fc6f8f16",
              getRoundInfo="8a9bb02a", disputeKits="acdbf51d")


def bind(rpc, c, head, spec):
    def read(name, fn, *args):
        data = "0x" + SELECT[fn] + "".join(f"{x:064x}" for x in args)
        return word_list(rpc("eth_call", [{"to": c[name], "data": data}, hex(head)]))

    def match(name, fn, other):
        need(read(name, fn) == [int(c[other], 16)], f"{name}.{fn} does not point to {other}")

    for name in ("DecisionVoting", "ConvictionVoting", "Agreement"):
        match(name, "kernel", "Kernel")
    for name in ("DecisionVoting", "ConvictionVoting"):
        match(name, "getAgreement", "Agreement")
    for name, fn, other in (
        ("ConvictionVoting", "requestToken", "DemoHoney"), ("ConvictionVoting", "stakeToken", "DemoHoney"), ("DecisionVoting", "token", "DemoHoney"),
        ("KlerosAgreementAdapter", "core", "KlerosCore"), ("KlerosAgreementAdapter", "agreement", "Agreement"),
        ("KlerosAgreementAdapter", "honey", "DemoHoney"), ("KlerosCore", "pinakion", "DemoHoney"),
        ("IdentityRegistryEligibility", "identityRegistry", "OptimisticIdentityRegistry"),
        ("OptimisticIdentityRegistry", "stakeRegistry", "StakeRegistry"), ("StakeRegistry", "stakeToken", "DemoHoney"),
    ):
        match(name, fn, other)
    need(read("DemoHoney", "parentToken") == [int(PARENT_HNY, 16)] and
         read("DemoHoney", "parentSnapShotBlock") == [PIN["number"] - 1], "wrong HNY clone parent or snapshot")
    keeper_court = number(spec["keeperCourtId"])
    need(read("IdentityRegistryEligibility", "humanCourtId") == [keeper_court], "wrong human court")
    court_config = read("KlerosCore", "courts", keeper_court)
    need(len(court_config) == 5 and court_config[4] == int(c["IdentityRegistryEligibility"], 16),
         "Keeper court does not enforce the identity eligibility predicate")
    a = {k: address(spec["actors"][k]) for k in ("proposer", "challenger", "verifiedKeeper", "pendingApplicant")}
    need(a["verifiedKeeper"] != a["pendingApplicant"], "Keeper and pending applicant must be distinct")
    for actor, verified in (("verifiedKeeper", 1), ("pendingApplicant", 0)):
        identity = int(a[actor], 16)
        need(read("OptimisticIdentityRegistry", "isVerified", identity) == [verified] and
             read("IdentityRegistryEligibility", "isEligible", identity, keeper_court) == [verified],
             f"{actor}: registry/eligibility mismatch")
    seed = spec["seed"]
    arrays = {}
    for key in ("identityApplicationIds", "convictionProposalIds", "decisionVoteIds"):
        vals = seed[key]
        need(isinstance(vals, list) and vals and len(vals) < 1024 and all(number(v) == v for v in vals) and
             len(set(vals)) == len(vals), f"invalid or empty seed.{key}")
        arrays[key] = vals
    pending = int(a["pendingApplicant"], 16)
    latest, = read("OptimisticIdentityRegistry", "latestApplicationOf", pending)
    need(latest in arrays["identityApplicationIds"], "pending applicant not in seed")
    for i in arrays["identityApplicationIds"]:
        app = read("OptimisticIdentityRegistry", "applications", i)
        need(len(app) >= 12 and app[0] != 0 and app[5] != 0, "missing seed application")
        if i == latest:
            need(app[0] == pending and app[5] == 1, "not a pending application")
    votes, = read("DecisionVoting", "votesLength")
    need(all(i < votes for i in arrays["decisionVoteIds"]), "missing Decision vote")
    link = {k: number(seed["linkedCase"][k]) for k in ("proposalId", "agreementActionId", "challengeId", "coreDisputeId")}
    p, action, challenge, core = (link[k] for k in ("proposalId", "agreementActionId", "challengeId", "coreDisputeId"))
    need(action and challenge and p in arrays["convictionProposalIds"], "missing linked Conviction proposal or action")
    for i in arrays["convictionProposalIds"]:
        pr = read("ConvictionVoting", "getProposal", i)
        need(len(pr) >= 10 and pr[8] != 0, "invalid seeded Conviction proposal")
        if i == p:
            need(pr[6] == action and pr[8] == int(a["proposer"], 16), "proposal/action or proposer mismatch")
    ar = read("Agreement", "getAction", action)
    need(len(ar) >= 9 and ar[0] == int(c["ConvictionVoting"], 16) and ar[1] == p and ar[7] == challenge
         and ar[4] == int(a["proposer"], 16), "Agreement action context mismatch")
    need(read("Agreement", "getSetting", ar[3])[0] == int(c["KlerosAgreementAdapter"], 16), "wrong action arbitrator")
    ch = read("Agreement", "getChallenge", challenge)
    aid, = read("KlerosAgreementAdapter", "agreementDisputeByCore", core)
    need(len(ch) >= 10 and ch[0] == action and ch[1] == int(a["challenger"], 16) and ch[5] in (2, 3, 4, 5) and ch[8] == aid and aid != 0,
         "Agreement challenge/adapter mismatch")
    dis = read("KlerosAgreementAdapter", "disputes", aid)
    need(len(dis) == 4 and dis[0] == core and dis[2] == 1, "adapter/Core dispute mismatch")
    case = read("KlerosCore", "disputes", core)
    need(len(case) == 5 and case[1] == int(c["KlerosAgreementAdapter"], 16),
         "Core case is not arbitrated for the bound Agreement adapter")
    rounds, = read("KlerosCore", "getNumberOfRounds", core)
    need(rounds > 0, "linked Core dispute has no rounds")
    info = read("KlerosCore", "getRoundInfo", core, rounds - 1)
    # ABI return is a single dynamic Round tuple (first word is its offset).
    need(len(info) > 1 and info[0] == 32, "unexpected Core round ABI")
    need(read("KlerosCore", "disputeKits", info[1]) == [int(c["DisputeKit"], 16)], "round references another kit")
    return a, dict(arrays, linkedCase=link), keeper_court


def produce(mode, spec, root, endpoint, rpc):
    need(number(spec["schemaVersion"]) == 1 and spec["kind"] == "fresh-fork-seed-record", "wrong seed record kind/version")
    ref = spec["protocolCommit"]
    need(isinstance(ref, str) and re.fullmatch("[a-f0-9]{40}", ref), "pin the protocol commit")
    need(quantity(rpc("eth_chainId", [])) == 31337, "expected local runtime chain 31337")
    head = number(spec["checkpointBlock"])
    need(head > PIN["number"], "checkpoint must follow the pinned Gnosis source block")
    need(block(rpc, PIN["number"])[0] == PIN["hash"], "wrong source fork hash")
    headhash, timestamp, _ = block(rpc, head)
    need(hash32(spec["checkpointHash"]) == headhash, "wrong seed checkpoint")
    inputs = spec["deployments"]
    need(isinstance(inputs, dict) and 0 < len(inputs) <= len(REQUIRED + OPTIONAL), "missing deployments")
    evidence = {}
    for name, item in inputs.items():
        need(name in REQUIRED + OPTIONAL, f"unknown deployment name: {name}")
        evidence[name] = deployment(rpc, name, item, root, head)
    addrs = {name: d["address"] for name, d in evidence.items()}
    need(len(set(addrs.values())) == len(addrs), "distinct deployment roles cannot alias")
    missing = sorted(set(REQUIRED) - evidence.keys())
    out = {"schemaVersion": 1, "kind": "fresh-fork-inventory", "chainId": 31337, "rpcUrl": endpoint,
           "sourceFork": {"chainId": 100, "blockNumber": PIN["number"], "blockHash": PIN["hash"]},
           "seedCheckpoint": {"blockNumber": head, "blockHash": headhash, "timestamp": timestamp},
           "contracts": addrs, "deploymentEvidence": {"protocolCommit": ref, "contracts": evidence},
           "missingForWeb": missing,
           "optionalDeployments": {n: ("recorded" if n in evidence else "not-recorded") for n in OPTIONAL}}
    if mode == "web":
        need(not missing, "cannot bind partial inventory; missing: " + ", ".join(missing))
        actors, seed, court = bind(rpc, addrs, head, spec)
        out.update(kind="local-fork", actors=actors, seed=seed,
                   court={"keeperCourtId": court, "adapterFromBlock": evidence["KlerosAgreementAdapter"]["creationBlock"]})
    need(block(rpc, head)[0] == headhash, "checkpoint changed during validation")
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("inventory", "web"))
    parser.add_argument("record", type=pathlib.Path)
    parser.add_argument("--rpc", required=True, help="literal local HTTP RPC; no environment fallback")
    a = parser.parse_args()
    try:
        rpc = ReadRPC(a.rpc)
        obj = produce(a.mode, json.loads(a.record.read_text()), a.record.parent, a.rpc, rpc)
        print(json.dumps(obj, indent=2, sort_keys=True))
        return 0
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError, IndexError) as e:
        print(f"Manifest refused: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
