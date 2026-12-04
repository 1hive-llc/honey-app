"""No network test of the governance layer's exact local ABI and receipt contracts."""

import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import Mock, patch

SCRATCH = Path(__file__).resolve().parents[2] / ".test-state"
SCRATCH.mkdir(exist_ok=True)

PATH = Path(__file__).resolve().parents[1] / "scripts/local-runtime/governance.py"
SPEC = importlib.util.spec_from_file_location("governance", PATH)
g = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(g)


def wn(*ints):
    return "0x" + "".join(f"{i:064x}" for i in ints)


def a(n):
    return f"0x{n:040x}"


def receipt(emitter, topics, data):
    tx, block = wn(88), wn(99)
    return {"transactionHash": tx, "blockHash": block, "logs": [
        {"address": emitter, "topics": topics, "data": data, "transactionHash": tx, "blockHash": block}
    ]}


@unittest.skipUnless(shutil.which("cast"), "Foundry cast required for local ABI encoding")
class LocalGovernanceTest(unittest.TestCase):
    def test_aragon_creation_reads_address_from_event_and_checks_both_bindings(self):
        admin, kernel, app = map(a, (1, 2, 3))
        _, impl = g.LEGACY["Agreement"]
        node = Mock(spec=["assert_owned", "read", "send", "mutate"])
        app_id = 782
        event = "NewAppProxy(address,bool,bytes32)"
        node.send.return_value = receipt(kernel, [g.cast("keccak", event)], wn(3, 1, app_id))
        with patch.object(g, "get_address", side_effect=[impl, kernel, impl]), \
             patch.object(g, "scalar", return_value=app_id), patch.object(g, "code_at"):
            self.assertEqual(g.new_app(node, admin, kernel, "Agreement", "0x")[0], app)
        expected = g.calldata("newAppInstance(bytes32,address,bytes,bool)", wn(app_id), impl, "0x", "false")
        node.send.assert_called_once_with("newAppInstance", admin, expected, kernel)

    def test_bad_proxy_event_is_rejected(self):
        node = Mock(spec=["assert_owned", "read", "send", "mutate"])
        event = "NewAppProxy(address,bool,bytes32)"
        for data in (wn(3, 0, 782), wn(3, 1, 783), wn(int(g.DAO, 16), 1, 782)):
            with self.subTest(data=data), patch.object(g, "get_address", return_value=g.LEGACY["Agreement"][1]), \
                 patch.object(g, "scalar", return_value=782), patch.object(g, "code_at") as code:
                node.send.return_value = receipt(a(2), [g.cast("keccak", event)], data)
                with self.assertRaises(g.GovernanceError):
                    g.new_app(node, a(1), a(2), "Agreement", "0x")
                code.assert_not_called()

    def test_funding_action_receipt_and_state(self):
        cv, agreement, proposer = map(a, (11, 12, 13))
        node = Mock(spec=["assert_owned", "read", "send", "mutate"])
        event = "ProposalAdded(address,uint256,uint256,string,bytes,uint256,bool,address)"
        node.send.return_value = receipt(cv, [g.cast("keccak", event), wn(13), wn(2), wn(41)], "0x")
        reads = [
            [g.REQUEST, 0, 13, 0, 0, 0, 41, 0, 13, 1000],
            [11, 2, 1, 1, 13, 0, 288, 0, 0, 0],
        ]
        with patch.object(g, "scalar", return_value=2), patch.object(g, "read", side_effect=reads):
            self.assertEqual(g.seed_conviction(node, cv, agreement, proposer, "Local", "0x1234", g.REQUEST),
                             {"proposalId": 2, "agreementActionId": 41})
        node.send.assert_called_once_with(
            "addProposal", proposer,
            g.calldata("addProposal(string,bytes,uint256,bool,address)", "Local", "0x1234", g.REQUEST, "false", proposer),
            cv,
        )
        node.send.return_value["logs"][0]["blockHash"] = wn(123)
        with patch.object(g, "scalar", return_value=2), self.assertRaisesRegex(g.GovernanceError, "receipt"):
            g.seed_conviction(node, cv, agreement, proposer, "Local", "0x1234", g.REQUEST)

    def test_stage_refuses_wrong_chain_or_production_roles_before_send(self):
        node = Mock(spec=["assert_owned", "read", "send", "mutate"])
        node.read.return_value = "0x64"
        with self.assertRaisesRegex(g.GovernanceError, "31337"):
            g.prepare_governance(node, {}, a(5), None, {}, None)
        node.read.return_value = "0x7a69"
        base = dict(zip(("Kernel", "ACL", "Agent", "DecisionVoting", "DemoHoney", "HookedTokenManager"),
                        [a(1), a(2), a(3), a(4), g.HNY, a(6)]))
        with self.assertRaisesRegex(g.GovernanceError, "production contract"):
            g.prepare_governance(node, base, a(5), None, {}, None)
        node.send.assert_not_called()

    def test_deployment_abi_is_exact_file_and_not_overwritten(self):
        with tempfile.TemporaryDirectory(dir=SCRATCH) as directory:
            abi = [{"type": "function", "name": "stakeToken", "outputs": [{"type": "address"}]}]
            record = g.deployment(directory, "ConvictionVoting", a(15), {"transactionHash": wn(77)}, abi)
            saved = (Path(directory) / record["abi"]).read_bytes()
            self.assertEqual(record["abiSha256"], hashlib.sha256(saved).hexdigest())
            self.assertEqual(record["creationTx"], wn(77))
            self.assertEqual(json.loads(saved), abi)
            with self.assertRaises(FileExistsError):
                g.deployment(directory, "ConvictionVoting", a(16), {"transactionHash": wn(78)}, abi)


if __name__ == "__main__":
    unittest.main()
