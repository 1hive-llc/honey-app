"""Fresh legacy apps and seed records; transactions go through OwnedAnvil only."""

from contextlib import contextmanager
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

ZERO = "0x" + "00" * 20
PIN = 49_449_952
HNY = "0x71850b7e9ee3f13ab46d67167341e4bdc905eef9"
DAO = "0x8ccbeab14b5ac4a431fffc39f4bec4089020a155"
POOL = "0x4ba7362f9189572cbb1216819a45aba0d0b2d1cb"
LIVE_DECISION = "0xfbd0b2726070a9d6aff6d7216c9e9340eae68b2a"
LIVE_CONTROLLER = "0xed062e26c8f41a9088d060156edc7fc6c17d5825"
LEGACY = {
    "Agreement": ("0x59a15718992a42082ab2306bc6cbd662958a178c", "0xe2b44f206f4ce313c6d3b85496a7f85194ec10fb"),
    "ConvictionVoting": ("0x0b21081c6f8b1990f53fc76279cc41ba22d7afe2", "0x4e18915179a846f90b0342f16e0b274090733ac7"),
}
FACTORY_HASH = "686553721938868a79365e711e8c0fa9bbb1c597fd95ce05a07499fd70e36804"
HNY_UNIT = 10**18
BOND = 10 * HNY_UNIT
TREASURY_SEED = 1000 * HNY_UNIT
REQUEST = HNY_UNIT


class GovernanceError(RuntimeError):
    pass


def check(test, message):
    if not test:
        raise GovernanceError(message)


def addr(value):
    if isinstance(value, dict):
        value = value["address"]
    check(isinstance(value, str) and re.fullmatch(r"0x[0-9a-fA-F]{40}", value), "invalid address")
    return value.lower()


FORBIDDEN = {ZERO, DAO, HNY, POOL, LIVE_DECISION, LIVE_CONTROLLER}
FORBIDDEN.update(address for pair in LEGACY.values() for address in pair)


def distinct_local(*addresses):
    check(len(set(addresses)) == len(addresses) and not FORBIDDEN.intersection(addresses),
          "duplicate, zero or production contract in demo addresses")


@lru_cache(maxsize=512)
def cast(*args):
    # No RPC arguments or environment credentials go to cast: only ABI encoding and hashing.
    check(args[0] in {"calldata", "keccak"}, "only read-only local cast encoding and hashing allowed")
    env = {"PATH": os.environ.get("PATH", os.defpath), "LANG": "C"}
    out = subprocess.run(["cast", *map(str, args)], env=env, check=True, text=True,
                         capture_output=True, timeout=10).stdout.strip()
    check(re.fullmatch(r"0x[0-9a-fA-F]*", out) and len(out) % 2 == 0, "invalid cast output")
    return out.lower()


def calldata(signature, *args):
    return cast("calldata", signature, *args)


def words(data):
    check(isinstance(data, str) and re.fullmatch(r"0x(?:[0-9a-fA-F]{64})*", data), "malformed ABI response")
    return [int(data[i:i + 64], 16) for i in range(2, len(data), 64)]


def read(node, target, signature, *args):
    return words(node.read("eth_call", [{"to": addr(target), "data": calldata(signature, *args)}, "latest"]))


def scalar(node, target, signature, *args):
    result = read(node, target, signature, *args)
    check(len(result) == 1, f"expected single-word {signature} result")
    return result[0]


def address_word(value):
    check(0 <= value < 2**160, "noncanonical ABI address")
    return f"0x{value:040x}"


def get_address(node, target, signature, *args):
    return address_word(scalar(node, target, signature, *args))


def code_at(node, target):
    code = node.read("eth_getCode", [addr(target), "latest"])
    check(isinstance(code, str) and re.fullmatch(r"0x(?:[0-9a-fA-F]{2})+", code),
          "expected deployed bytecode")
    return code


def send(node, sender, target, signature, *args):
    return node.send(signature.partition("(")[0], addr(sender), calldata(signature, *args), addr(target))


def one_log(receipt, emitter, event, topics):
    selector = cast("keccak", event)
    logs = [log for log in receipt["logs"] if addr(log["address"]) == emitter and
            len(log["topics"]) == topics and log["topics"][0].lower() == selector]
    check(len(logs) == 1, f"expected one {event} from {emitter}")
    log = logs[0]
    check(log.get("removed", False) is False and log["transactionHash"] == receipt["transactionHash"] and
          log["blockHash"] == receipt["blockHash"], "event is not bound to creation receipt")
    return log


def base_bindings(node, base):
    node.assert_owned()
    check(node.read("eth_chainId", []) == "0x7a69", "fresh runtime must be chain 31337")
    names = ("Kernel", "ACL", "Agent", "DecisionVoting", "DemoHoney", "HookedTokenManager")
    out = {name: addr(base[name]) for name in names}
    distinct_local(*out.values())
    kernel, acl, agent, decision, token, manager = out.values()
    check(get_address(node, kernel, "acl()") == acl and
          get_address(node, agent, "kernel()") == kernel and
          get_address(node, decision, "kernel()") == kernel and
          get_address(node, manager, "kernel()") == kernel, "base app/ACL Kernel mismatch")
    check(get_address(node, token, "parentToken()") == HNY and
          scalar(node, token, "parentSnapShotBlock()") == PIN - 1 and
          get_address(node, token, "controller()") == manager and
          get_address(node, manager, "token()") == token and
          get_address(node, decision, "token()") == token, "demo token binding mismatch")
    return out


@contextmanager
def demo_actor(node, sender):
    result = node.mutate("anvil_impersonateAccount", [sender])
    check(result is None or result is True, "local test actor not available")
    try:
        yield
    except BaseException:
        # A failed transaction guard can make the process untrusted for further calls.
        # Preserve that cause. The owning context always closes the node on error.
        try:
            node.mutate("anvil_stopImpersonatingAccount", [sender])
        except Exception:
            pass
        raise
    else:
        result = node.mutate("anvil_stopImpersonatingAccount", [sender])
        check(result is None or result is True, "test actor remained unlocked")


def artifact_factory(path):
    raw = Path(path).read_bytes()
    check(hashlib.sha256(raw).hexdigest() == FACTORY_HASH, "expected pinned StakingFactory build")
    artifact = json.loads(raw)
    return artifact["bytecode"], artifact["abi"]


def plain_abi(value):
    if isinstance(value, (str, Path)):
        value = json.loads(Path(value).read_text())
    if isinstance(value, dict):
        value = value["abi"]
    check(isinstance(value, list) and value and all(isinstance(item, dict) for item in value), "invalid ABI array")
    return value


def deployment(output, name, address, receipt, abi):
    output = Path(output)
    (output / "abi").mkdir(exist_ok=True)
    path = output / "abi" / f"{name}.json"
    with path.open("x") as f:
        f.write(json.dumps(abi, separators=(",", ":")) + "\n")
    return {
        "address": address, "creationTx": receipt["transactionHash"],
        "abi": f"abi/{name}.json", "abiSha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


def new_app(node, admin, kernel, name, init):
    old, impl = LEGACY[name]
    check(get_address(node, old, "implementation()") == impl, f"legacy {name} implementation drift")
    app_id = f"0x{scalar(node, old, 'appId()'):064x}"
    receipt = send(node, admin, kernel, "newAppInstance(bytes32,address,bytes,bool)", app_id, impl, init, "false")
    event = words(one_log(receipt, kernel, "NewAppProxy(address,bool,bytes32)", 1)["data"])
    check(len(event) == 3 and event[1:] == [1, int(app_id, 16)], f"unexpected {name} proxy event")
    app = address_word(event[0])
    distinct_local(app, kernel)
    code_at(node, app)
    check(get_address(node, app, "kernel()") == kernel and get_address(node, app, "implementation()") == impl,
          f"{name} proxy binding mismatch")
    return app, receipt


def prepare_governance(node, base, admin, staking_factory_artifact, abis, output):
    """Create local apps, leaving Agreement deliberately uninitialized for its immutable adapter."""
    b = base_bindings(node, base)
    admin = addr(admin)
    distinct_local(admin, *b.values())
    kernel, token, pool = b["Kernel"], b["DemoHoney"], b["Agent"]
    factory_code, factory_abi = artifact_factory(staking_factory_artifact)
    agreement_abi = plain_abi(abis["Agreement"])
    conviction_abi = plain_abi(abis["ConvictionVoting"])
    old, _ = LEGACY["ConvictionVoting"]
    terms = [scalar(node, old, attr + "()") for attr in
             ("decay", "maxRatio", "weight", "minThresholdStakePercentage")]
    init = calldata("initialize(address,address,address,address,address,uint256,uint256,uint256,uint256)",
                    token, token, ZERO, ZERO, pool, *terms)
    with demo_actor(node, admin):
        factory_tx = node.send("deployStakingFactory", admin, factory_code, None)
        factory = addr(factory_tx["contractAddress"])
        code_at(node, factory)
        agreement, agreement_tx = new_app(node, admin, kernel, "Agreement", "0x")
        conviction, conviction_tx = new_app(node, admin, kernel, "ConvictionVoting", init)
    distinct_local(*b.values(), admin, factory, agreement, conviction)
    check(scalar(node, agreement, "hasInitialized()") == 0 and
          scalar(node, conviction, "hasInitialized()") == 1, "unexpected app initializer state")
    return {
        "StakingFactory": deployment(output, "StakingFactory", factory, factory_tx, factory_abi),
        "Agreement": deployment(output, "Agreement", agreement, agreement_tx, agreement_abi),
        "ConvictionVoting": deployment(output, "ConvictionVoting", conviction, conviction_tx, conviction_abi),
    }


def grant(node, admin, acl, entity, target, name, allow_existing=False):
    role = cast("keccak", name)
    manager = get_address(node, acl, "getPermissionManager(address,bytes32)", target, role)
    if manager == ZERO:
        send(node, admin, acl, "createPermission(address,address,bytes32,address)", entity, target, role, admin)
    else:
        check(allow_existing and manager == admin, f"unexpected permission manager for {name}")
        send(node, admin, acl, "grantPermission(address,address,bytes32)", entity, target, role)
    check(scalar(node, acl, "hasPermission(address,address,bytes32)", entity, target, role) == 1, f"missing {name}")
    return role


def revoke(node, admin, acl, entity, target, role):
    send(node, admin, acl, "revokePermission(address,address,bytes32)", entity, target, role)
    check(scalar(node, acl, "hasPermission(address,address,bytes32)", entity, target, role) == 0,
          "temporary role remained in effect")


def check_action(node, agreement, app, author, item_id, action_id):
    action = read(node, agreement, "getAction(uint256)", action_id)
    check(action_id > 0 and len(action) >= 10 and action[:6] ==
          [int(app, 16), item_id, 1, 1, int(author, 16), 0] and action[7:9] == [0, 0],
          "unexpected or already challenged Agreement action")


def seed_conviction(node, conviction, agreement, proposer, title, context, amount=None):
    item_id = scalar(node, conviction, "proposalCounter()")
    if amount is None:
        receipt = send(node, proposer, conviction, "addSignalingProposal(string,bytes)", title, context)
    else:
        receipt = send(node, proposer, conviction, "addProposal(string,bytes,uint256,bool,address)",
                       title, context, amount, "false", proposer)
    log = one_log(receipt, conviction, "ProposalAdded(address,uint256,uint256,string,bytes,uint256,bool,address)", 4)
    sender, item, action = [int(t, 16) for t in log["topics"][1:]]
    check(sender == int(proposer, 16) and item == item_id, "unexpected Conviction creation log")
    p = read(node, conviction, "getProposal(uint256)", item_id)
    check(len(p) == 10 and p[:3] == [amount or 0, 0, int(proposer, 16) if amount is not None else 0] and
          p[6:9] == [action, 0, int(proposer, 16)],
          "unexpected open Conviction proposal")
    check_action(node, agreement, conviction, proposer, item_id, action)
    return {"proposalId": item_id, "agreementActionId": action}


def activate_governance(node, base, prepared, adapter, admin, proposer, challenger, response_seconds, wallet=None):
    """Bind the real court; seed an open funding proposal, signal and vote, without opening a case."""
    b = base_bindings(node, base)
    agreement, cv, factory = (addr(prepared[n]) for n in ("Agreement", "ConvictionVoting", "StakingFactory"))
    admin, proposer, challenger, adapter = map(addr, (admin, proposer, challenger, adapter))
    distinct_local(admin, proposer, challenger, adapter, agreement, cv, factory, *b.values())
    kernel, acl, treasury, decision, token, manager = b.values()
    check(type(response_seconds) is int and 0 < response_seconds < 2**64, "invalid Agreement response window")
    check(get_address(node, agreement, "kernel()") == kernel and get_address(node, cv, "kernel()") == kernel and
          get_address(node, agreement, "implementation()") == LEGACY["Agreement"][1] and
          get_address(node, cv, "implementation()") == LEGACY["ConvictionVoting"][1] and
          not scalar(node, agreement, "hasInitialized()"), "wrong Agreement/Conviction proxy")
    check(get_address(node, cv, "stakeToken()") == token and get_address(node, cv, "requestToken()") == token and
          get_address(node, cv, "vault()") == treasury, "Conviction asset or treasury mismatch")
    code_at(node, factory)
    code_at(node, adapter)
    core = get_address(node, adapter, "core()")
    distinct_local(core, admin, proposer, challenger, adapter, agreement, cv, factory, *b.values())
    check(get_address(node, adapter, "agreement()") == agreement and
          get_address(node, adapter, "honey()") == token and
          get_address(node, core, "pinakion()") == token, "Agreement court/fee token mismatch")
    fees = read(node, adapter, "getDisputeFees()")
    check(len(fees) == 3 and fees[:2] == [int(adapter, 16), int(token, 16)], "unexpected adapter fee quote")
    fee = fees[2]
    old_conviction, _ = LEGACY["ConvictionVoting"]
    historic_checks = [(HNY, "totalSupply()", ()), (HNY, "controller()", ()),
                       (HNY, "balanceOf(address)", (POOL,)), (old_conviction, "proposalCounter()", ())]
    historical_before = [scalar(node, target, signature, *args) for target, signature, args in historic_checks]

    with demo_actor(node, admin):
        send(node, admin, agreement, "initialize(address,bool,string,bytes,address)", adapter, "false",
             "Honey local demonstration", "0x" + b"Local fork only".hex(), factory)
        check(read(node, agreement, "getSetting(uint256)", 1)[0] == int(adapter, 16) and
              get_address(node, agreement, "stakingFactory()") == factory, "Agreement failed to bind court/factory")
        grant(node, admin, acl, admin, agreement, "MANAGE_DISPUTABLE_ROLE")
        for app in (cv, decision):
            grant(node, admin, acl, agreement, app, "SET_AGREEMENT_ROLE")
            send(node, admin, agreement, "activate(address,address,uint64,uint256,uint256)", app, token,
                 response_seconds, BOND, BOND)
            check(get_address(node, app, "getAgreement()") == agreement and
                  read(node, agreement, "getDisputableInfo(address)", app) == [1, 1] and
                  read(node, agreement, "getCollateralRequirement(address,uint256)", app, 1) ==
                  [int(token, 16), response_seconds, BOND, BOND], "wrong Agreement collateral or activation")
            grant(node, admin, acl, challenger, app, "CHALLENGE_ROLE")
        grant(node, admin, acl, proposer, cv, "CREATE_PROPOSALS_ROLE")
        grant(node, admin, acl, proposer, decision, "CREATE_VOTES_ROLE")
        grant(node, admin, acl, cv, treasury, "TRANSFER_ROLE")
        hook_role = grant(node, admin, acl, admin, manager, "SET_HOOK_ROLE", allow_existing=True)
        send(node, admin, manager, "registerHook(address)", cv)
        check(get_address(node, cv, "getTokenManager()") == manager, "Conviction transfer hook missing")
        revoke(node, admin, acl, admin, manager, hook_role)
        mint_role = grant(node, admin, acl, admin, manager, "MINT_ROLE", allow_existing=True)
        proposer_seed = scalar(node, token, "totalSupply()") // 4 + 3 * BOND + fee
        recipients = [(proposer, proposer_seed), (challenger, BOND + fee), (treasury, TREASURY_SEED)]
        if wallet is not None:
            recipients.append((wallet, 250 * HNY_UNIT))
        for who, amount in recipients:
            before = scalar(node, token, "balanceOf(address)", who)
            send(node, admin, manager, "mint(address,uint256)", who, amount)
            check(scalar(node, token, "balanceOf(address)", who) == before + amount, "demo mint delta mismatch")
        revoke(node, admin, acl, admin, manager, mint_role)

    staking = get_address(node, factory, "getInstance(address)", token)
    distinct_local(staking, *b.values(), admin, proposer, challenger, adapter, agreement, cv, factory)
    code_at(node, staking)
    with demo_actor(node, challenger):
        send(node, challenger, agreement, "sign(uint256)", 1)
        send(node, challenger, token, "approve(address,uint256)", agreement, BOND + fee)
        check(scalar(node, token, "allowance(address,address)", challenger, agreement) == BOND + fee,
              "challenger has no matching demo bond/fee approval")

    with demo_actor(node, proposer):
        send(node, proposer, token, "approve(address,uint256)", staking, 3 * BOND)
        send(node, proposer, staking, "stake(uint256,bytes)", 3 * BOND, "0x")
        send(node, proposer, staking, "allowManager(address,uint256,bytes)", agreement, 3 * BOND, "0x")
        send(node, proposer, token, "approve(address,uint256)", agreement, fee)
        send(node, proposer, agreement, "sign(uint256)", 1)
        check(scalar(node, token, "allowance(address,address)", proposer, agreement) == fee,
              "proposer has no matching demo fee approval")

        funding = seed_conviction(node, cv, agreement, proposer, "Demo community contribution",
                                  "0x" + b"Local funding proposal".hex(), REQUEST)
        signal = seed_conviction(node, cv, agreement, proposer, "Demo roadmap direction",
                                 "0x" + b"Local signaling proposal".hex())
        send(node, proposer, cv, "stakeToProposal(uint256,uint256)", funding["proposalId"], 100 * HNY_UNIT)
        check(scalar(node, cv, "getProposalVoterStake(uint256,address)", funding["proposalId"], proposer)
              == 100 * HNY_UNIT, "funding support not recorded")
        check(scalar(node, agreement, "canPerformChallenge(uint256,address)", funding["agreementActionId"], challenger)
              == 1, "funding proposal cannot be challenged by seeded human")

        vote = scalar(node, decision, "votesLength()")
        # Harmless executable CallsScript: zero a DemoHoney allowance, never a token transfer.
        action_data = calldata("approve(address,uint256)", proposer, 0)[2:]
        script = "0x00000001" + token[2:] + f"{len(action_data) // 2:08x}" + action_data
        executor = get_address(node, decision, "getEVMScriptExecutor(bytes)", script)
        code_at(node, executor)
        vote_tx = send(node, proposer, decision, "newVote(bytes,bytes)", script,
                       "0x" + b"Demo-only zero approval".hex())
        vote_data = read(node, decision, "getVote(uint256)", vote)
        check(len(vote_data) == 13 and vote_data[4] == int(vote_tx["blockNumber"], 16) - 1 and
              vote_data[5] == 0 and vote_data[-1] == int(cast("keccak", script), 16),
              "unexpected seeded Decision vote")
        check_action(node, agreement, decision, proposer, vote, vote_data[7])
        if wallet is not None:
            check(scalar(node, token, "balanceOfAt(address,uint256)", wallet, vote_data[4]) == 250 * HNY_UNIT,
                  "demo wallet had no snapshot balance")
            check(scalar(node, decision, "canVote(uint256,address)", vote, wallet) == 1,
                  "demo wallet cannot vote at the seeded checkpoint")
        check(scalar(node, staking, "lockedBalanceOf(address)", proposer) == 3 * BOND, "proposal bonds not locked")

    for (target, signature, args), old_value in zip(historic_checks, historical_before, strict=True):
        check(scalar(node, target, signature, *args) == old_value,
              f"historical Gnosis state changed during seed: {target} {signature}")
    return {
        "convictionProposalIds": [funding["proposalId"], signal["proposalId"]],
        "decisionVoteIds": [vote],
        "openConviction": funding,
    }
