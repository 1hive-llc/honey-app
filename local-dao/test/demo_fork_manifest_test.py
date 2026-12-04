"""Manifest tests using synthetic RPC responses."""
import contextlib
import hashlib
import importlib.util
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest

SCRATCH = pathlib.Path(__file__).resolve().parents[2] / ".test-state"
SCRATCH.mkdir(exist_ok=True)


SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "scripts/demo-fork-manifest.py"
spec = importlib.util.spec_from_file_location("manifest", SCRIPT)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
BASE = m.PIN["number"]
HEAD = BASE + 10
def fakeaddr(n):
    return f"0x{n:040x}"


def fakehash(n):
    return f"0x{n:064x}"


def words(*v):
    return "0x" + "".join(f"{x:064x}" for x in v)


class Replay:
    def __init__(self, tmp):
        (tmp / "abi").mkdir()
        abi = b'[{"name":"mock","type":"function"}]'
        (tmp / "abi/Test.json").write_bytes(abi)
        self.names = {k: fakeaddr(i + 11) for i, k in enumerate(m.REQUIRED)}
        self.actors = {k: fakeaddr(50 + i) for i, k in enumerate(("verifiedKeeper", "pendingApplicant", "proposer", "challenger"))}
        self.namesByAddress = {v: k for k, v in self.names.items()}
        self.txs = {fakehash(i + 70): k for i, k in enumerate(self.names)}
        self.record = {"schemaVersion": 1, "kind": "fresh-fork-seed-record", "protocolCommit": "a1" * 20,
                       "checkpointBlock": HEAD, "checkpointHash": fakehash(HEAD), "keeperCourtId": 5,
                       "actors": self.actors.copy(), "seed": {"convictionProposalIds": [2], "decisionVoteIds": [0],
                       "identityApplicationIds": [4, 7], "linkedCase": {"proposalId": 2, "agreementActionId": 3,
                       "challengeId": 5, "coreDisputeId": 0}},
                       "deployments": {name: {"address": self.names[name], "creationTx": tx,
                                       "abi": "abi/Test.json", "abiSha256": hashlib.sha256(abi).hexdigest()}
                                       for tx, name in self.txs.items()}}
        self.head_reads = 0
        self.overrides = {}

    def __call__(self, method, params):
        if method in self.overrides:
            return self.overrides[method](params)
        return self.default(method, params)

    def default(self, method, args):
        if method == "eth_chainId":
            return hex(31337)
        if method == "eth_getBlockByNumber":
            n = int(args[0], 16)
            self.head_reads += n == HEAD
            return {"number": hex(n), "timestamp": hex(2345), "hash": m.PIN["hash"] if n == BASE else fakehash(n),
                    "transactions": list(self.txs) if n == BASE + 2 else []}
        if method == "eth_getTransactionReceipt":
            name = self.txs[args[0]]
            return {"transactionHash": args[0], "blockHash": fakehash(BASE + 2), "blockNumber": hex(BASE + 2),
                    "status": "0x1", "contractAddress": None if name == "DecisionVoting" else self.names[name]}
        if method == "debug_traceTransaction":
            return {"type": "CALL", "calls": [{"type": "CREATE2", "to": self.names[self.txs[args[0]]]}]}
        if method == "eth_getCode":
            if args[0] in m.SOURCES.values():
                return "0x610009"
            return "0x" if int(args[1], 16) < BASE + 2 else "0x610007"
        if method == "eth_call":
            return self.eth_call(args)
        raise AssertionError(method)

    def eth_call(self, args):
        call, tag = args
        assert tag == hex(HEAD)
        name = self.namesByAddress[call["to"]]
        if call["data"] == "0x5c60da1b":
            return words(int(m.SOURCES[m.LEGACY[name]], 16))
        meth = {v: k for k, v in m.SELECT.items()}[call["data"][2:10]]
        params = [int(call["data"][i:i+64], 16) for i in range(10, len(call["data"]), 64)]
        ka = lambda k: int(self.names[k], 16)
        actor = lambda k: int(self.actors[k], 16)
        if (name, meth) in self.overrides:
            return words(*self.overrides[name, meth](params))
        dest = {"token":"DemoHoney", "stakeToken":"DemoHoney", "requestToken":"DemoHoney", "kernel":"Kernel",
                "getAgreement":"Agreement", "honey":"DemoHoney", "agreement":"Agreement", "core":"KlerosCore",
                "stakeRegistry":"StakeRegistry", "identityRegistry":"OptimisticIdentityRegistry", "pinakion":"DemoHoney"}
        if meth in dest:
            return words(ka(dest[meth]))
        if meth in ("isVerified", "isEligible"):
            return words(int(params[0] == actor("verifiedKeeper")))
        if meth == "applications":
            return words(actor("pendingApplicant") if params[0] == 7 else actor("verifiedKeeper"), 0, 0, 0, 0,
                         1 if params[0] == 7 else 3, 0, 0, 0, 0, 0, 0)
        if meth == "disputes" and name == "KlerosCore":
            return words(5, ka("KlerosAgreementAdapter"), 2, 0, 123)
        values = {"parentToken":[int(m.PARENT_HNY, 16)], "parentSnapShotBlock":[BASE-1], "humanCourtId":[5],
                  "courts":[0, 0, 0, 0, ka("IdentityRegistryEligibility")], "latestApplicationOf":[7],
                  "votesLength":[1], "getProposal":[0, 0, 0, 0, 0, 0, 3, 0, actor("proposer"), 0],
                  "getAction":[ka("ConvictionVoting"), 2, 0, 9, actor("proposer"), 0, 0, 5, 1],
                  "getChallenge":[3, actor("challenger"), 0, 0, 0, 2, 0, 0, 999, 0],
                  "getSetting":[ka("KlerosAgreementAdapter"), 0, 0, 0], "agreementDisputeByCore":[999],
                  "disputes":[0, 0, 1, 0], "getNumberOfRounds":[1], "getRoundInfo":[32, 1],
                  "disputeKits":[ka("DisputeKit")]}
        return words(*values[meth])


@contextlib.contextmanager
def serve(rpc):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            payload = json.dumps({"jsonrpc":"2.0", "id":req["id"], "result":rpc(req["method"], req["params"])}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        def log_message(self, *_):
            pass
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


class ManifestTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=SCRATCH)
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.rpc = Replay(self.root)

    def produce(self, mode="web"):
        return m.produce(mode, self.rpc.record, self.root, "http://127.0.0.1:8545", self.rpc)

    def test_web_and_factory_receipt(self):
        out = self.produce()
        self.assertEqual(out["kind"], "local-fork")
        self.assertEqual(out["seed"]["linkedCase"]["coreDisputeId"], 0)
        self.assertEqual(out["court"]["adapterFromBlock"], BASE + 2)
        self.assertEqual(out["deploymentEvidence"]["contracts"]["DecisionVoting"]["creationProof"], "callTracer.create")
        self.assertEqual(out["optionalDeployments"]["TopicStanding"], "not-recorded")
        self.assertEqual(out["deploymentEvidence"]["contracts"]["Agreement"]["proxyImplementation"]["reference"],
                         m.SOURCES["agreement"])

    def test_never_bind_partial_as_full(self):
        del self.rpc.record["deployments"]["StakeRegistry"]
        out = self.produce("inventory")
        self.assertEqual(out["kind"], "fresh-fork-inventory")
        self.assertEqual(out["missingForWeb"], ["StakeRegistry"])
        with self.assertRaisesRegex(ValueError, "partial"):
            self.produce()

    def test_refuse_receipt_for_wrong_internal_creation_and_failed_ancestor(self):
        for frame in ({"type":"CREATE", "to":fakeaddr(223)},
                      {"type":"CALL", "error":"revert", "calls":[{"type":"CREATE", "to":self.rpc.names["DecisionVoting"]}]}):
            self.rpc.overrides["debug_traceTransaction"] = lambda _: frame
            with self.assertRaisesRegex(ValueError, "no successful CREATE"):
                self.produce()

    def test_stale_source_reorg_old_code_orphan_wrong_chain(self):
        d = self.rpc.default
        for method, thunk, error in (
            ("eth_chainId", lambda _:hex(100), "31337"),
            ("eth_getCode", lambda _:"0xbeef", "before receipt"),
            ("eth_getTransactionReceipt", lambda p:dict(d("eth_getTransactionReceipt", p), status="0x0"), "failed"),
            ("eth_getTransactionReceipt", lambda p:dict(d("eth_getTransactionReceipt", p), blockHash=fakehash(1)), "orphan"),
            ("eth_getBlockByNumber", lambda p:dict(d("eth_getBlockByNumber", p), hash=fakehash(1))
             if p[0] == hex(BASE) else d("eth_getBlockByNumber", p), "source fork"),
            ("eth_getBlockByNumber", lambda p:dict(d("eth_getBlockByNumber", p), hash=fakehash(1))
             if p[0] == hex(HEAD) and self.rpc.head_reads else d("eth_getBlockByNumber", p), "changed"),
        ):
            with self.subTest(error=error):
                self.rpc.head_reads = 0
                self.rpc.overrides = {method: thunk}
                with self.assertRaisesRegex(ValueError, error):
                    self.produce()

    def test_reject_unpinned_or_external_abi(self):
        dep = next(iter(self.rpc.record["deployments"].values()))
        dep["abi"] = "../anything.json"
        with self.assertRaisesRegex(ValueError, "bundled"):
            self.produce()
        dep.update(abi="abi/Test.json", abiSha256="b"*64)
        with self.assertRaisesRegex(ValueError, "digest"):
            self.produce()

    def test_wrong_identity_evidence_kit_or_case_cannot_bind(self):
        for key, value, error in (
            (("KlerosCore","courts"), [0]*5, "does not enforce"),
            (("OptimisticIdentityRegistry","isVerified"), [0], "mismatch"),
            (("KlerosAgreementAdapter","disputes"), [42,0,1,0], "dispute mismatch"),
            (("KlerosCore","disputeKits"), [1], "another kit"),
            (("KlerosCore","disputes"), [5,1,0,0,0], "not arbitrated"),
        ):
            with self.subTest(key=key):
                self.rpc.overrides = {key: lambda _:value}
                with self.assertRaisesRegex(ValueError, error):
                    self.produce()

    def test_no_external_fallback_or_implicit_credential(self):
        for url in ("https://rpc.gnosischain.com", "http://127.0.0.1", "http://127.0.0.1:1/?token=x",
                    "http://user:pass@127.0.0.1:8545", "http://evil:8545", "http://127.0.0.1.evil:8545"):
            with self.assertRaises(ValueError):
                m.ReadRPC(url)

    def test_manifest_command_on_mock_rpc(self):
        record = self.root/"record.json"
        record.write_text(json.dumps(self.rpc.record))
        with serve(self.rpc) as url:
            cmd = [sys.executable, "-B", str(SCRIPT), "web", str(record), "--rpc", url]
            r = subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            out = json.loads(r.stdout)
            self.assertEqual(out["rpcUrl"], url)
            self.rpc.overrides["eth_chainId"] = lambda _:hex(100)
            fail = subprocess.run(cmd, capture_output=True, text=True)
            self.assertNotEqual(fail.returncode, 0)
            self.assertFalse(fail.stdout)


if __name__ == "__main__":
    unittest.main()
