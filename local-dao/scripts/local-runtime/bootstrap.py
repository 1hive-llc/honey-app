"""Normal MiniMe/Aragon deployment calls on an OwnedAnvil, not a web manifest."""
import functools
import hashlib
import json
import re
import secrets
import subprocess
from pathlib import Path

from safety import CHAIN, PIN, PIN_HASH, child_environment, local_url, require

SNAPSHOT = PIN - 1
ZERO = "0x" + "00" * 20
ANY = "0x" + "ff" * 20
HISTORICAL = {
    "token": "0x71850b7e9ee3f13ab46d67167341e4bdc905eef9",
    "kernel": "0x8ccbeab14b5ac4a431fffc39f4bec4089020a155",
    "acl": "0xbc4fb635636b81e60a4e356c4dceb53cac507d03",
    "agent": "0x4ba7362f9189572cbb1216819a45aba0d0b2d1cb",
    "decision": "0xfbd0b2726070a9d6aff6d7216c9e9340eae68b2a",
    "controller": "0xed062e26c8f41a9088d060156edc7fc6c17d5825",
}
FACTORY = "0x4037f97fcc94287257e50bd14c7da9cb4df18250"
BASES = {
    "kernel": "0x336ebb4def4da4fad6936874b8c952e800024653",
    "acl": "0x4499948d089330df05795b08aa23a964027b9cd8",
    "agent": "0xa6ad366bfd2f43615bbec56f50cf606036fc11fe",
    "decision": "0x4fdc6f0684128f1234c4c053e7fe998324c1839a",
    "controller": "0xbba6f5611202b2e1a24c8cfcbb4278754ebcbe99",
}
ROOT = Path(__file__).resolve().parents[2]
CHECKS = {
    "actual_evm_chain_31337", "owned_fresh_process", "pinned_archive", "receipt_confirmed_creations",
    "legacy_implementations", "isolated_apps", "snapshot_supply_and_pool_balance", "real_approval_hook",
    "admin_handoff", "historical_state_unchanged", "unfunded_actors_and_agent", "agreement_unbound",
    "vote_creation_disabled",
}


@functools.lru_cache(maxsize=256)
def cast(*args):
    # ABI encoding and hashing only. Never cast send, wallet, RPC, or a signing command.
    require(args[0] in ("calldata", "keccak", "abi-encode"), "nonlocal cast command forbidden")
    result = subprocess.run(["cast", *map(str, args)], capture_output=True, text=True,
                            timeout=15, env=child_environment())
    require(result.returncode == 0, "cast ABI encoding failed")
    return result.stdout.strip().lower()


def words(value):
    require(isinstance(value, str) and value.startswith("0x") and (len(value) - 2) % 64 == 0,
            "invalid ABI word encoding")
    return [int(value[i:i + 64], 16) for i in range(2, len(value), 64)]


def address(value):
    values = words(value)
    require(len(values) == 1 and 0 < values[0] < 2**160, "invalid nonzero ABI address")
    return "0x" + value[-40:].lower()


def event_address(receipt, emitter, event, candidate):
    signature = cast("keccak", event)
    matches = [log for log in receipt["logs"] if log["address"].lower() == emitter
               and log["topics"] and log["topics"][0].lower() == signature]
    require(len(matches) == 1, f"expected one {event} creation event")
    log = matches[0]
    require(not log.get("removed", False) and log["transactionHash"] == receipt["transactionHash"]
            and log["blockHash"] == receipt["blockHash"], "creation event receipt mismatch")
    encoded = words(log["data"])
    for topic in log["topics"][1:]:
        encoded.extend(words(topic))
    require(int(candidate, 16) in encoded, "receipt does not confirm the created address")
    return candidate


class Bootstrap:
    def __init__(self, runtime, profile):
        self.runtime = runtime
        self.profile = profile
        self.sender = "0x" + secrets.token_hex(20)
        self.admin = "0x" + secrets.token_hex(20)
        self.addresses = {}
        self.checks = {}
        self.creation_receipts = {}
        self.readbacks = []
        profiles = json.loads((ROOT / "config/demo/timing.json").read_text())
        self.periods = profiles[profile]["decision"]

    def call(self, target, signature, *args):
        result = self.runtime.read("eth_call", [{"from": self.sender, "to": target,
                                   "data": cast("calldata", signature, *args)}, "latest"])
        self.readbacks.append({"target": target, "signature": signature, "args": list(args),
                               "result": result, "block": self.runtime.head[0]})
        return result

    def addr(self, target, signature, *args):
        return address(self.call(target, signature, *args))

    def number(self, target, signature, *args):
        result = words(self.call(target, signature, *args))
        require(len(result) == 1, "expected single ABI integer")
        return result[0]

    def tx(self, label, target, signature, *args):
        return self.runtime.send(label, self.sender, cast("calldata", signature, *args), target)

    def create(self, name, target, signature, event, *args):
        candidate = self.addr(target, signature, *args)
        require(candidate not in (*HISTORICAL.values(), *self.addresses.values(), ZERO, self.sender, self.admin),
                "creation address is not distinct")
        require(self.runtime.read("eth_getCode", [candidate, "latest"]) == "0x", "creation address already has code")
        receipt = self.tx("create_" + name, target, signature, *args)
        created = event_address(receipt, target, event, candidate)
        require(self.runtime.read("eth_getCode", [created, "latest"]) != "0x", "created address has no code")
        self.addresses[name] = created
        self.creation_receipts[name] = receipt["transactionHash"]
        return created

    def historical_state(self):
        h = HISTORICAL
        role = cast("keccak", "APP_MANAGER_ROLE")
        return {
            "parent_controller": self.addr(h["token"], "controller()"),
            "parent_supply": self.number(h["token"], "totalSupply()"),
            "parent_pool_balance": self.number(h["token"], "balanceOf(address)", h["agent"]),
            "kernel_acl": self.addr(h["kernel"], "acl()"),
            "app_manager": self.addr(h["acl"], "getPermissionManager(address,bytes32)", h["kernel"], role),
            "decision_token": self.addr(h["decision"], "token()"),
            "controller_token": self.addr(h["controller"], "token()"),
            "operator_permission": self.number(h["acl"], "hasPermission(address,address,bytes32)",
                                                self.sender, h["kernel"], role),
            "admin_permission": self.number(h["acl"], "hasPermission(address,address,bytes32)",
                                             self.admin, h["kernel"], role),
        }

    def handoff(self, app, role):
        acl = self.addresses["acl"]
        self.tx("grant_admin", acl, "grantPermission(address,address,bytes32)", self.admin, app, role)
        self.tx("revoke_operator", acl, "revokePermission(address,address,bytes32)", self.sender, app, role)
        self.tx("handoff_manager", acl, "setPermissionManager(address,address,bytes32)", self.admin, app, role)
        require(self.addr(acl, "getPermissionManager(address,bytes32)", app, role) == self.admin,
                "admin is not permission manager")
        require(self.number(acl, "hasPermission(address,address,bytes32)", self.admin, app, role) == 1
                and self.number(acl, "hasPermission(address,address,bytes32)", self.sender, app, role) == 0,
                "permission handoff failed")

    def run(self):
        r, h = self.runtime, HISTORICAL
        r.assert_owned()
        for account in (self.sender, self.admin):
            require(r.read("eth_getCode", [account, "latest"]) == "0x"
                    and int(r.read("eth_getTransactionCount", [account, "latest"]), 16) == 0
                    and int(r.read("eth_getBalance", [account, "latest"]), 16) == 0,
                    "synthetic local actor is not empty")
        before = self.historical_state()
        require(before["parent_controller"] == h["controller"] and before["decision_token"] == h["token"]
                and before["controller_token"] == h["token"] and before["kernel_acl"] == h["acl"]
                and before["operator_permission"] == before["admin_permission"] == 0,
                "unexpected historical bindings or actors")
        for name, base in BASES.items():
            require(self.addr(h[name], "implementation()") == base
                    and r.read("eth_getCode", [base, "latest"]) != "0x", "unexpected historical implementation")
        supply = self.number(h["token"], "totalSupplyAt(uint256)", SNAPSHOT)
        pool_balance = self.number(h["token"], "balanceOfAt(address,uint256)", h["agent"], SNAPSHOT)
        require(supply >= pool_balance > 0, "empty historical snapshot")
        decimals = self.number(h["token"], "decimals()")
        r.mutate("anvil_impersonateAccount", [self.sender])
        token = self.create("token", h["token"], "createCloneToken(string,uint8,string,uint256,bool)",
                            "NewCloneToken(address,uint256)", "Demo Honey (No Value)", decimals,
                            "DEMOHNY", SNAPSHOT, "true")
        require(self.addr(token, "controller()") == self.sender, "clone not controlled by local actor")
        kernel = self.create("kernel", FACTORY, "newDAO(address)", "DeployDAO(address)", self.sender)
        acl = self.addr(kernel, "acl()")
        require(acl not in (*h.values(), *self.addresses.values())
                and r.read("eth_getCode", [acl, hex(PIN)]) == "0x", "ACL is not fresh")
        self.addresses["acl"] = acl
        self.creation_receipts["acl"] = self.creation_receipts["kernel"]
        app_role = self.call(kernel, "APP_MANAGER_ROLE()")
        create_role = self.call(acl, "CREATE_PERMISSIONS_ROLE()")
        self.tx("grant_operator_app_install", acl, "createPermission(address,address,bytes32,address)",
                self.sender, kernel, app_role, self.sender)

        def install(name, initialization):
            return self.create(name, kernel, "newAppInstance(bytes32,address,bytes,bool)",
                               "NewAppProxy(address,bool,bytes32)", self.call(h[name], "appId()"),
                               BASES[name], initialization, "false")

        agent = install("agent", cast("calldata", "initialize()"))
        controller = install("controller", "0x")
        self.tx("bind_clone_controller", token, "changeController(address)", controller)
        self.tx("initialize_controller", controller, "initialize(address,bool,uint256)", token, "true", 0)
        for value in (1, 0):
            self.tx("approval_hook_" + str(value), token, "approve(address,uint256)", controller, value)
            require(self.number(token, "allowance(address,address)", self.sender, controller) == value,
                    "real controller approval callback failed")
        p = self.periods
        settings = [p["vote"], 5 * 10**17, 10**17, p["delegated"], p["quiet"], p["extension"], p["execution_delay"]]
        decision = install("decision", cast("calldata",
                           "initialize(address,uint64,uint64,uint64,uint64,uint64,uint64,uint64)", token, *settings))
        registry = self.addr(decision, "getEVMScriptRegistry()")
        require(registry != self.addr(h["decision"], "getEVMScriptRegistry()")
                and r.read("eth_getCode", [registry, hex(PIN)]) == "0x"
                and r.read("eth_getCode", [registry, "latest"]) != "0x", "registry is not fresh")
        self.addresses["script_registry"] = registry
        self.creation_receipts["script_registry"] = self.creation_receipts["kernel"]
        self.handoff(kernel, app_role)
        self.handoff(acl, create_role)

        for name in ("kernel", "acl", "agent", "controller", "decision"):
            require(self.addr(self.addresses[name], "implementation()") == BASES[name], "wrong fresh implementation")
        for name in ("acl", "agent", "controller", "decision"):
            target = self.addresses[name]
            require(self.addr(target, "kernel()") == kernel and self.number(target, "hasInitialized()") == 1,
                    "fresh app not initialized in fresh Kernel")
        require(self.addr(token, "parentToken()") == h["token"]
                and self.number(token, "parentSnapShotBlock()") == SNAPSHOT
                and self.number(token, "totalSupply()") == supply
                and self.number(token, "balanceOf(address)", h["agent"]) == pool_balance
                and self.number(token, "transfersEnabled()") == 1, "clone snapshot readback failed")
        require(self.call(token, "name()") == cast("abi-encode", "f(string)", "Demo Honey (No Value)")
                and self.call(token, "symbol()") == cast("abi-encode", "f(string)", "DEMOHNY")
                and self.number(token, "decimals()") == decimals, "clone metadata mismatch")
        require(self.addr(token, "controller()") == controller and self.addr(controller, "token()") == token
                and self.addr(decision, "token()") == token, "fresh token/controller/Decision binding failed")
        require(words(self.call(decision, "getSetting(uint256)", 0)) == settings
                and self.number(decision, "votesLength()") == 0, "Decision settings/votes mismatch")
        require(self.number(decision, "getAgreement()") == 0, "Agreement must remain unbound")
        for actor in (self.sender, self.admin, ANY):
            require(self.number(acl, "hasPermission(address,address,bytes32)", actor, decision,
                                cast("keccak", "CREATE_VOTES_ROLE")) == 0, "vote creation prematurely enabled")
        require(self.number(acl, "getPermissionManager(address,bytes32)", decision,
                            cast("keccak", "CREATE_VOTES_ROLE")) == 0, "vote creation has a manager")
        for actor in (agent, self.sender, self.admin):
            require(self.number(token, "balanceOf(address)", actor) == 0
                    and int(r.read("eth_getBalance", [actor, "latest"]), 16) == 0, "unexpected demo funding")
        require(self.historical_state() == before, "historical bindings/balances/permissions changed")
        r.mutate("anvil_stopImpersonatingAccount", [self.sender])
        self.checks = {name: True for name in sorted(CHECKS)}
        code_hashes = {}
        for name, target in self.addresses.items():
            code = r.read("eth_getCode", [target, "latest"])
            require(code != "0x", "missing fresh runtime code")
            code_hashes[name] = hashlib.sha256(bytes.fromhex(code[2:])).hexdigest()
        snapshot = r.mutate("evm_snapshot", [])
        r.assert_owned()
        state_path = r.output / "checkpoint.json"
        state_path.write_text(json.dumps({"format": "anvil_dumpState", "state": r.read("anvil_dumpState", [])}) + "\n")
        r.assert_owned()
        evidence = {
            "format": "honey-local-bootstrap-evidence/v1", "scope": "partial-local-bootstrap",
            "baseline": "b6458dfc2577b0baa3f61e17d51c0a306fa37078",
            "runtime": {"chain_id": CHAIN, "rpc_url": r.url, "pid": r.process.pid, "instance_id": r.instance,
                        "status": "checkpointed"},
            "upstream": {"chain_id": 100, "block": PIN, "block_hash": PIN_HASH, "origin": r.archive.url,
                         "read_methods": dict(r.archive.counts)},
            "snapshot_block": SNAPSHOT, "profile": self.profile, "decision_settings": settings,
            "operator": self.sender, "admin": self.admin, "addresses": self.addresses,
            "runtime_code_sha256": code_hashes,
            "implementations": BASES, "creation_transactions": self.creation_receipts,
            "inherited_supply": str(supply), "inherited_pool_balance": str(pool_balance),
            "receipts": r.receipts, "readbacks": self.readbacks, "checks": self.checks,
            "checkpoint": {"block": r.head[0], "block_hash": r.head[1], "snapshot_id": snapshot,
                           "file": state_path.name, "sha256": hashlib.sha256(state_path.read_bytes()).hexdigest()},
            "integration_pending": ["Agreement", "Conviction", "Disputes/Kleros", "identity", "web manifest"],
        }
        validate_evidence(evidence, r.output)
        (r.output / "evidence.json").write_text(json.dumps(evidence, indent=2) + "\n")
        return evidence


def validate_evidence(value, directory):
    """Dedicated bootstrap evidence validation, deliberately not the web manifest schema."""
    require(value["format"] == "honey-local-bootstrap-evidence/v1", "unknown evidence format")
    require(value["scope"] == "partial-local-bootstrap", "wrong evidence scope")
    local_url(value["runtime"]["rpc_url"])
    require(value["runtime"]["chain_id"] == CHAIN and value["runtime"]["instance_id"], "wrong runtime evidence")
    up = value["upstream"]
    require((up["chain_id"], up["block"], up["block_hash"]) == (100, PIN, PIN_HASH), "wrong upstream evidence")
    require(value["snapshot_block"] == SNAPSHOT and set(value["checks"]) == CHECKS
            and all(v is True for v in value["checks"].values()),
            "incomplete bootstrap checks")
    addresses = value["addresses"]
    require(set(addresses) == {"token", "kernel", "acl", "agent", "controller", "decision", "script_registry"}
            and len(set(addresses.values())) == len(addresses), "missing or overlapping fresh contracts")
    for addr in addresses.values():
        require(addr not in HISTORICAL.values() and re.fullmatch(r"0x[0-9a-f]{40}", addr)
                and int(addr, 16) > 0, "invalid fresh address")
    require(set(value["runtime_code_sha256"]) == set(addresses)
            and all(re.fullmatch(r"[0-9a-f]{64}", digest) for digest in value["runtime_code_sha256"].values()),
            "missing fresh code digests")
    receipts = value["receipts"]
    require(receipts, "no actual transaction receipts")
    hashes = set()
    last_block = PIN
    for record in receipts:
        receipt, request = record["receipt"], record["request"]
        require(int(receipt["status"], 16) == 1 and int(receipt["blockNumber"], 16) == last_block + 1,
                "unsuccessful or noncontiguous local receipt")
        require(request["chainId"] == hex(CHAIN) and request["value"] == request["gasPrice"] == "0x0"
                and receipt["from"].lower() == request["from"] == value["operator"]
                and receipt["to"].lower() == request["to"], "receipt/request mismatch")
        require(receipt["transactionHash"] not in hashes, "reused transaction receipt")
        actual = record["transaction"]
        require(actual["hash"] == receipt["transactionHash"] and actual["blockHash"] == receipt["blockHash"]
                and int(actual["chainId"], 16) == CHAIN and actual["input"] == request["data"]
                and actual["from"].lower() == request["from"] and actual["to"].lower() == request["to"]
                and actual["nonce"] == request["nonce"]
                and int(actual["gasPrice"], 16) == int(actual["value"], 16) == int(receipt["effectiveGasPrice"], 16) == 0,
                "mined transaction evidence mismatch")
        hashes.add(receipt["transactionHash"])
        last_block += 1
    require(set(value["creation_transactions"]) == set(addresses)
            and set(value["creation_transactions"].values()) <= hashes, "missing creation receipts")
    by_hash = {record["receipt"]["transactionHash"]: record["receipt"] for record in receipts}
    for name, emitter, event in (
        ("token", HISTORICAL["token"], "NewCloneToken(address,uint256)"),
        ("kernel", FACTORY, "DeployDAO(address)"),
        *((name, addresses["kernel"], "NewAppProxy(address,bool,bytes32)") for name in ("agent", "controller", "decision")),
    ):
        event_address(by_hash[value["creation_transactions"][name]], emitter, event, addresses[name])
    for name, owner, signature in (("acl", "kernel", "acl()"), ("script_registry", "decision", "getEVMScriptRegistry()")):
        require(any(record["target"] == addresses[owner] and record["signature"] == signature
                    and address(record["result"]) == addresses[name] for record in value["readbacks"]),
                "missing factory-created dependency readback")
    checkpoint = value["checkpoint"]
    require(checkpoint["block"] == last_block and checkpoint["block_hash"] == receipts[-1]["receipt"]["blockHash"],
            "checkpoint does not match receipts")
    require(checkpoint["file"] == "checkpoint.json", "unexpected checkpoint path")
    require(hashlib.sha256((directory / checkpoint["file"]).read_bytes()).hexdigest() == checkpoint["sha256"],
            "checkpoint digest mismatch")
    return value
