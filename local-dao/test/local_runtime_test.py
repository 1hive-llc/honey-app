"""Dedicated bootstrap safety tests. Synthetic unit data is never emitted as runtime evidence."""
import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

SCRATCH = Path(__file__).resolve().parents[2] / ".test-state"
SCRATCH.mkdir(exist_ok=True)

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts/local-runtime"))
import bootstrap
import safety


def observation():
    return [hex(safety.CHAIN), "0x" + f"{safety.CHAIN:064x}",
            {"clientVersion": "anvil/v1.7.1", "instanceId": "new-test-instance",
             "forkedNetwork": {"chainId": 100, "forkBlockNumber": safety.PIN, "forkBlockHash": safety.PIN_HASH}},
            {"number": hex(safety.PIN), "hash": safety.PIN_HASH}]


class RuntimeSafetyTest(unittest.TestCase):
    def test_direct_creation_and_contract_call_recipients(self):
        target = "0x" + "ab" * 20
        self.assertTrue(safety.matches_target(None, None))
        self.assertTrue(safety.matches_target(target, target))
        self.assertFalse(safety.matches_target(target, None))
        self.assertFalse(safety.matches_target(None, target))

    def test_literal_high_loopback_only(self):
        self.assertEqual(safety.local_url("http://127.0.0.1:54321"), 54321)
        for url in ("https://rpc.gnosischain.com", "http://192.168.1.1:54321", "http://0.0.0.0:54321",
                    "http://localhost:54321", "http://127.0.0.1:8545", "http://127.0.0.1:99999",
                    "http://127.0.0.1:54321/", "http://127.0.0.1:54321?foo=bar",
                    "http://127.0.0.1:54321@evil.test", "http://user@127.0.0.1:54321",
                    "http://127.0.0.1:054321", "http://[::1]:54321"):
            with self.subTest(url=url), self.assertRaises(safety.Rejected):
                safety.local_url(url)

    def test_archive_rejects_credentials_and_ambiguous_origin(self):
        for url in ("http://archive.test", "https://user:secret@archive.test", "https://archive.test/key",
                    "https://archive.test?key=value", "https://archive.test#fragment", "https://archive.test:444"):
            with self.subTest(url=url), self.assertRaises(safety.Rejected):
                safety.Archive(url)

    def test_no_upstream_mutations_or_unpinned_reads(self):
        archive = safety.Archive("https://archive.test")
        with patch.object(safety, "rpc") as network:
            for method, params in (
                ("eth_sendTransaction", [{}]), ("eth_sendRawTransaction", ["0x"]),
                ("anvil_setBalance", ["0x1", "0x1"]), ("eth_sign", []),
                ("eth_getStorageAt", ["0x1", "0x0", "latest"]),
                ("eth_getBlockByNumber", [hex(safety.PIN + 1), False]),
                ("eth_getBlockByHash", ["0x" + "ab" * 32, False]),
                ("eth_getCode", ["0x1", hex(safety.PIN - 1)]),
            ):
                with self.subTest(method=method, params=params), self.assertRaises(safety.Rejected):
                    archive.call(method, params)
            network.assert_not_called()

    def test_pinned_archive_reads_and_identity(self):
        archive = safety.Archive("https://archive.test")
        with patch.object(safety, "rpc", side_effect=["0x64", {"number": hex(safety.PIN), "hash": safety.PIN_HASH}]):
            self.assertEqual(archive.verify()["hash"], safety.PIN_HASH)
        for response in ("0x1",):
            with patch.object(safety, "rpc", return_value=response), self.assertRaises(safety.Rejected):
                archive.call("eth_chainId", [])
        with patch.object(safety, "rpc", return_value={"number": hex(safety.PIN), "hash": "wrong"}), self.assertRaises(safety.Rejected):
            archive.call("eth_getBlockByNumber", [hex(safety.PIN), False])

    def test_accepts_only_fresh_pinned_chain(self):
        safety.validate_runtime(*observation())
        for change in ("rpc_chain", "evm_chain", "source_chain", "pin", "hash", "head", "client", "instance"):
            values = observation()
            if change == "rpc_chain": values[0] = "0x64"
            if change == "evm_chain": values[1] = "0x64"
            if change == "source_chain": values[2]["forkedNetwork"]["chainId"] = 1
            if change == "pin": values[2]["forkedNetwork"]["forkBlockNumber"] += 1
            if change == "hash": values[2]["forkedNetwork"]["forkBlockHash"] = "wrong"
            if change == "head": values[3]["number"] = hex(safety.PIN + 1)
            if change == "client": values[2]["clientVersion"] = "other"
            if change == "instance": values[2]["instanceId"] = ""
            with self.subTest(change=change), self.assertRaises(safety.Rejected):
                safety.validate_runtime(*values)

    def test_reset_replacement_and_stale_checkpoint_rejected(self):
        with self.assertRaisesRegex(safety.Rejected, "stale/reset/replaced"):
            safety.validate_runtime(*observation(), instance="previous-test-instance")
        with self.assertRaisesRegex(safety.Rejected, "stale/reused"):
            safety.validate_runtime(*observation(), expected_head=(safety.PIN + 1, "new-block"))

    def runtime(self, directory):
        runtime = safety.OwnedAnvil(Mock(), Path(directory))
        runtime.url = "http://127.0.0.1:54321"
        runtime.instance = "new-test-instance"
        runtime.process = Mock(pid=123, poll=Mock(return_value=None))
        return runtime

    def test_mutation_checks_reject_before_send(self):
        with tempfile.TemporaryDirectory(dir=SCRATCH) as directory:
            for reason in ("nonloopback", "wrongchain", "wrongevm", "replaced", "advanced", "dead", "unowned", "closed"):
                runtime = self.runtime(directory)
                values = observation()
                if reason == "nonloopback": runtime.url = "http://example.test:54321"
                if reason == "wrongchain": values[0] = "0x64"
                if reason == "wrongevm": values[1] = "0x64"
                if reason == "replaced": values[2]["instanceId"] = "old"
                if reason == "advanced": values[3]["number"] = hex(safety.PIN + 1)
                if reason == "closed": runtime.closed = True
                runtime.read = Mock(side_effect=[values[2], values[3], values[0], values[1]])
                error = safety.Rejected(reason) if reason in ("dead", "unowned") else None
                with self.subTest(reason=reason), patch.object(safety, "listener_owned", side_effect=error), \
                     patch.object(safety, "rpc") as writes, self.assertRaises(safety.Rejected):
                    runtime.send("test", "0x" + "12" * 20, "0x", "0x" + "34" * 20)
                writes.assert_not_called()

    def test_listener_requires_exact_live_child_and_bind(self):
        process = Mock(pid=123, poll=Mock(return_value=None))
        for output in ("p999\nn127.0.0.1:54321\n", "p123\nn*:54321\n", "p123\np999\nn127.0.0.1:54321\n", ""):
            with patch.object(safety.subprocess, "run", return_value=Mock(returncode=0, stdout=output)), \
                 self.assertRaises(safety.Rejected):
                safety.listener_owned(process, 54321)
        with patch.object(safety.subprocess, "run", return_value=Mock(returncode=0, stdout="p123\nn127.0.0.1:54321\n")):
            safety.listener_owned(process, 54321)
        process.poll.return_value = 1
        with self.assertRaises(safety.Rejected):
            safety.listener_owned(process, 54321)

    def test_normal_and_exception_exit_stop_only_owned_child(self):
        with tempfile.TemporaryDirectory(dir=SCRATCH) as directory:
            runtime = self.runtime(directory)
            runtime.__exit__(RuntimeError, RuntimeError("test"), None)
            runtime.process.terminate.assert_called_once()
            runtime.process.wait.assert_called_once_with(timeout=5)
            runtime.process.kill.assert_not_called()
            self.assertTrue(runtime.closed)

    def test_unresponsive_child_is_reaped(self):
        with tempfile.TemporaryDirectory(dir=SCRATCH) as directory:
            runtime = self.runtime(directory)
            runtime.process.wait.side_effect = [subprocess.TimeoutExpired("anvil", 5), 0]
            runtime.close()
            runtime.process.kill.assert_called_once()
            self.assertEqual(runtime.process.wait.call_count, 2)

    def test_existing_output_and_attach_arguments_rejected_by_entry_point(self):
        entry = ROOT / "scripts/local-runtime/run.py"
        with tempfile.TemporaryDirectory(dir=SCRATCH) as directory:
            result = subprocess.run([sys.executable, "-B", str(entry), "bootstrap", "--output", directory], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("File exists", result.stderr)
            self.assertEqual(list(Path(directory).iterdir()), [])
        result = subprocess.run([sys.executable, "-B", str(entry), "bootstrap", "--rpc-url", "https://rpc.gnosischain.com"], capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)

    def test_cast_never_accepts_transaction_or_wallet_commands(self):
        for command in ("send", "publish", "wallet", "rpc"):
            with self.assertRaises(safety.Rejected):
                bootstrap.cast(command)

    def test_environment_excludes_rpc_keys_and_proxy(self):
        with patch.dict(safety.os.environ, {"PRIVATE_KEY": "synthetic", "HTTPS_PROXY": "synthetic", "ANVIL_IP_ADDR": "0.0.0.0"}):
            self.assertEqual(set(safety.child_environment()), {"PATH", "LANG", "LC_ALL"})

    def test_redirects_cannot_move_a_local_or_upstream_request(self):
        with self.assertRaises(safety.Rejected):
            safety.NoRedirect().redirect_request(None, None, 302, "redirect", {}, "https://other.test")

    def test_creation_needs_matching_real_receipt_event(self):
        candidate = "0x" + "12" * 20
        receipt = {"transactionHash": "tx", "blockHash": "block", "logs": [
            {"address": bootstrap.FACTORY, "topics": ["signature"], "data": "0x" + "00" * 12 + "12" * 20,
             "transactionHash": "tx", "blockHash": "block"}]}
        with patch.object(bootstrap, "cast", return_value="signature"):
            self.assertEqual(bootstrap.event_address(receipt, bootstrap.FACTORY, "DeployDAO(address)", candidate), candidate)
            for change in ("address", "transactionHash", "blockHash", "data"):
                bad = copy.deepcopy(receipt)
                bad["logs"][0][change] = "0x" + "00" * 32
                with self.subTest(change=change), self.assertRaises(safety.Rejected):
                    bootstrap.event_address(bad, bootstrap.FACTORY, "DeployDAO(address)", candidate)


if __name__ == "__main__":
    unittest.main()
