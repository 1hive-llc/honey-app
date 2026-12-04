"""Compose the demo stages inside the same owned Anvil run. Never attach to RPC."""
import json
import secrets
from pathlib import Path

from disputes import deploy_disputes
from governance import (BOND, HNY_UNIT, addr, check, demo_actor, deployment, distinct_local,
                        grant, one_log, plain_abi, read, revoke, scalar, send)
from governance import activate_governance, prepare_governance
from safety import OwnedAnvil

BASE_NAMES = {
    "token": "DemoHoney", "kernel": "Kernel", "acl": "ACL", "agent": "Agent",
    "controller": "HookedTokenManager", "decision": "DecisionVoting",
}


def check_actor(node, actor):
    check(node.read("eth_getCode", [actor, "latest"]) == "0x" and
          int(node.read("eth_getTransactionCount", [actor, "latest"]), 16) == 0,
          "seed actor must not already exist")


def seed(runtime, base_evidence, profile, artifact_dir, staking_factory, abi_paths, protocol_commit, wallet=None):
    """Create a seed-record; the separate manifest producer must verify it."""
    check(isinstance(runtime, OwnedAnvil), "requires the same process-owned Anvil")
    runtime.assert_owned()
    checkpoint = base_evidence["checkpoint"]
    check((checkpoint["block"], checkpoint["block_hash"]) == runtime.head and
          base_evidence["runtime"]["instance_id"] == runtime.instance, "base evidence is stale")
    output = Path(runtime.output)
    result_file = output / "seed-record.json"
    check(not result_file.exists() and not result_file.is_symlink(), "seed record already exists")
    base = {v: addr(base_evidence["addresses"][k]) for k, v in BASE_NAMES.items()}
    admin, deployer = (addr(base_evidence[k]) for k in ("admin", "operator"))
    actors = {name: "0x" + secrets.token_hex(20)
              for name in ("proposer", "challenger", "verifiedKeeper", "pendingApplicant")}
    distinct_local(*base.values(), admin, deployer, *actors.values())
    for actor in actors.values():
        check_actor(runtime, actor)

    if wallet is not None:
        wallet = addr(wallet)
        distinct_local(*base.values(), admin, deployer, *actors.values(), wallet)
        check_actor(runtime, wallet)
        check(int(runtime.read("eth_getBalance", [wallet, "latest"]), 16) == 0
              and scalar(runtime, base["DemoHoney"], "balanceOf(address)", wallet) == 0,
              "use a fresh disposable wallet with no balance on the pinned fork")
        runtime.mutate("anvil_setBalance", [wallet, hex(10**18)])
        check(int(runtime.read("eth_getBalance", [wallet, "latest"]), 16) == 10**18,
              "unable to fund local wallet gas")

    prepared = prepare_governance(runtime, base, admin, staking_factory, abi_paths, output)
    agreement = addr(prepared["Agreement"])
    token = base["DemoHoney"]
    with demo_actor(runtime, deployer), demo_actor(runtime, admin):
        court = deploy_disputes(runtime, artifact_dir, output, token, agreement, deployer, admin, profile)
    records = court["deployments"]
    adapter = addr(records["KlerosAgreementAdapter"])
    response = profile.get("timings_seconds", profile)["agreement"]["challenge_response"]
    applications = seed_keepers(runtime, base, court, admin, actors)
    ids = activate_governance(runtime, base, prepared, adapter, admin,
                              actors["proposer"], actors["challenger"], response, wallet=wallet)
    link = ids.pop("openConviction")
    ids["identityApplicationIds"] = applications
    ids["linkedCase"] = seed_case(runtime, agreement, adapter, actors, link)

    # Creation receipts from the real sub-transaction, not eth_call predictions.
    receipts = {item["receipt"]["transactionHash"]: item["receipt"] for item in runtime.receipts}
    for old, name in BASE_NAMES.items():
        if name not in abi_paths and name in {"ACL", "Agent", "HookedTokenManager"}:
            continue
        create_tx = base_evidence["creation_transactions"][old]
        records[name] = deployment(output, name, base[name], receipts[create_tx], plain_abi(abi_paths[name]))
    records.update(prepared)
    runtime.assert_owned()
    number, block_hash = runtime.head
    record = {
        "schemaVersion": 1, "kind": "fresh-fork-seed-record", "protocolCommit": protocol_commit,
        "checkpointBlock": number, "checkpointHash": block_hash, "keeperCourtId": court["keeperCourtId"],
        "deployments": records, "actors": actors, "seed": ids,
    }
    with result_file.open("x") as stream:
        json.dump(record, stream, indent=2)
        stream.write("\n")
    return result_file


def seed_keepers(node, base, court, admin, actors):
    verified, pending = actors["verifiedKeeper"], actors["pendingApplicant"]
    registry = addr(court["deployments"]["OptimisticIdentityRegistry"])
    ledger = addr(court["deployments"]["StakeRegistry"])
    core = addr(court["deployments"]["KlerosCore"])
    acl, token, manager = (base[k] for k in ("ACL", "DemoHoney", "HookedTokenManager"))
    with demo_actor(node, admin):
        mint = grant(node, admin, acl, admin, manager, "MINT_ROLE", allow_existing=True)
        for account, amount in ((verified, 1000 * HNY_UNIT + BOND), (pending, BOND)):
            send(node, admin, manager, "mint(address,uint256)", account, amount)
            check(scalar(node, token, "balanceOf(address)", account) == amount, "bad synthetic identity funding")
        revoke(node, admin, acl, admin, manager, mint)

    def apply(account, evidence):
        with demo_actor(node, account):
            send(node, account, token, "approve(address,uint256)", ledger, BOND)
            send(node, account, ledger, "deposit(uint256)", BOND)
            send(node, account, registry, "applyForVerification(bytes32)", evidence)
        return scalar(node, registry, "latestApplicationOf(address)", account)

    first = apply(verified, "0x" + "11" * 32)
    _, _, _, _, deadline, status, *_ = read(node, registry, "applications(uint256)", first)
    check(status == 1, "first identity was not pending")
    # Only a private, process-owned simulator stages time. No public-chain time control.
    node.mutate("evm_setNextBlockTimestamp", [deadline])
    with demo_actor(node, verified):
        send(node, verified, registry, "finalizeApplication(uint256)", first)
        check(scalar(node, registry, "isVerified(address)", verified) == 1, "Keeper not verified")
        send(node, verified, token, "approve(address,uint256)", core, 1000 * HNY_UNIT)
        send(node, verified, core, "setStake(uint96,uint256)", court["keeperCourtId"], 1000 * HNY_UNIT)

    second = apply(pending, "0x" + "22" * 32)
    check(second != first and scalar(node, registry, "isVerified(address)", pending) == 0,
          "second applicant must remain pending")
    return [first, second]


def seed_case(node, agreement, adapter, actors, link):
    action_id = link["agreementActionId"]
    with demo_actor(node, actors["challenger"]):
        send(node, actors["challenger"], agreement, "challengeAction(uint256,uint256,bool,bytes)",
             action_id, 0, "true", "0x" + b"Demo challenge evidence".hex())
    with demo_actor(node, actors["proposer"]):
        receipt = send(node, actors["proposer"], agreement, "disputeAction(uint256,bool)", action_id, "true")
    event = one_log(receipt, adapter, "DisputeCreated(uint256,uint256,bytes)", 3)
    adapter_id, core_id = (int(x, 16) for x in event["topics"][1:])
    challenge_id = read(node, agreement, "getAction(uint256)", action_id)[7]
    challenge = read(node, agreement, "getChallenge(uint256)", challenge_id)
    check(challenge[0] == action_id and challenge[8] == adapter_id and
          scalar(node, adapter, "agreementDisputeByCore(uint256)", core_id) == adapter_id,
          "seeded Agreement/Disputes identifiers do not match")
    return dict(link, challengeId=challenge_id, coreDisputeId=core_id)
