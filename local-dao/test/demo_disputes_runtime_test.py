"""Synthetic tests for the Disputes stage."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts/local-runtime"))
from disputes import (COURTS_GETTER, _abi, _call_data, _timing,  # noqa: E402
                      address, deploy_disputes)
from safety import Rejected  # noqa: E402


class TestContractInput(unittest.TestCase):
    def test_profiles_and_encoded_court_extra(self):
        profiles = json.loads((ROOT / "config/demo/timing.json").read_text())
        for name, profile in profiles.items():
            with self.subTest(profile=name):
                self.assertEqual(_timing({"timings_seconds": profile}),
                                 _timing(profile))
        self.assertEqual(_abi("uint256,uint256,uint256", 1, 3, 1),
                         "0x" + "".join(f"{v:064x}" for v in (1, 3, 1)))

    def test_court_configuration_uses_generated_storage_selector(self):
        self.assertEqual(_call_data(COURTS_GETTER, 1)[:10], "0x1f5a0dd2")

    def test_rejects_bad_inputs(self):
        with self.assertRaises(Rejected):
            deploy_disputes(object(), None, None, None, None, None, None, None)
        for bad in ("0x" + "0" * 40, "https://example.com", None):
            with self.subTest(address=bad), self.assertRaises(Rejected):
                address(bad)
        with self.assertRaises(Rejected):
            _timing({"agreement": {"challenge_response": 1800},
                     "court": {"evidence": 1800, "commit": True, "vote": 1800, "appeal": 1800}})
