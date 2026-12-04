"""Deploy fresh Disputes and Keeper contracts using an already-owned local Anvil.

This stage supplies mined contract references and ABI files for the fresh seed
record. It cannot attach to a URL. It deploys no legacy apps, changes no
Agreement setting, seeds no identities and does not open a case.
"""
import hashlib
import json
import re
import subprocess
from pathlib import Path

from safety import PIN, OwnedAnvil, Rejected, child_environment, require

ZERO = "0x" + "0" * 40
HNY_PARENT = "0x71850b7e9ee3f13ab46d67167341e4bdc905eef9"
WXDAI = "0xe91d153e0b41518a2ce8dd3d7944fa863463a97d"
ETHER = 10**18
KEEPER_COURT_ID = 1
COURTS_GETTER = "courts(uint256)"  # Generated storage-array getter, even though court APIs use uint96.
MAX_UINT = 2**256 - 1
MIN_STAKE, ALPHA, PER_SEAT_FEE, JUMP = 100 * ETHER, 1000, 3 * ETHER // 100, 511
BOND = 10 * ETHER
ARTIFACTS = {
    "KlerosCore": "KlerosCore",
    "SortitionModule": "SortitionModule",
    "DisputeKit": "DisputeKitClassic",
    "UUPSProxy": "UUPSProxy",
    "BlockHashRNG": "BlockHashRNG",
    "RatesConverter": "RatesConverter",
    "KlerosAgreementAdapter": "KlerosAgreementAdapter",
    "IdentityAdapter": "KlerosOptimisticArbitratorAdapter",
    "StakeRegistry": "StakeRegistry",
    "OptimisticIdentityRegistry": "OptimisticIdentityRegistry",
    "IdentityRegistryEligibility": "IdentityRegistryEligibility",
    "HoneyStakeWeightStrategy": "HoneyStakeWeightStrategy",
}
MANIFEST_NAMES = (
    "KlerosCore", "DisputeKit", "KlerosAgreementAdapter", "StakeRegistry",
    "OptimisticIdentityRegistry", "IdentityRegistryEligibility",
)


def address(value):
    require(isinstance(value, str) and re.fullmatch(r"0x[0-9a-fA-F]{40}", value)
            and value.lower() != ZERO, "expected a nonzero EVM address")
    return value.lower()


def _hex(value):
    require(isinstance(value, str) and re.fullmatch(r"0x(?:[0-9a-fA-F]{2})*", value),
            "expected hex bytes")
    return value.lower()


def _cast(mode, signature, *args):
    # No RPC, wallets, signing or user configuration are passed to Cast.
    def arg(value):
        if isinstance(value, tuple):
            return "[" + ",".join(map(arg, value)) + "]"
        return str(value).lower() if isinstance(value, bool) else str(value)

    res = subprocess.run(["cast", mode, signature, *(arg(x) for x in args)],
                         env=child_environment(), capture_output=True, text=True, timeout=10)
    require(res.returncode == 0, f"cannot {mode} for {signature}: {res.stderr.strip()}")
    return _hex(res.stdout.strip())


def _abi(types, *args):
    return _cast("abi-encode", f"f({types})", *args)


def _call_data(signature, *args):
    return _cast("calldata", signature, *args)


def _words(runtime, target, signature, *args):
    data = _call_data(signature, *args)
    try:
        raw = _hex(runtime.read("eth_call", [{"to": target, "data": data}, "latest"]))
    except Rejected as error:
        raise Rejected(f"read {signature} at {target}: {error}") from error
    require(len(raw) > 2 and (len(raw) - 2) % 64 == 0, f"invalid return data for {signature}")
    return tuple(int(raw[j:j + 64], 16) for j in range(2, len(raw), 64))


def _load(artifacts_dir, name):
    component = ARTIFACTS[name]
    source = "BlockhashRNG" if name == "BlockHashRNG" else component
    artifact = json.loads((Path(artifacts_dir) / f"{source}.sol" / f"{component}.json").read_text())
    bytecode = _hex(artifact["bytecode"]["object"])
    require(len(bytecode) > 2 and isinstance(artifact["abi"], list) and artifact["abi"],
            f"missing bytecode/ABI for {name}")
    return bytecode, artifact["abi"]


def _timing(profile):
    p = profile["timings_seconds"] if "timings_seconds" in profile else profile
    response = p["agreement"]["challenge_response"]
    windows = tuple(p["court"][k] for k in ("evidence", "commit", "vote", "appeal"))
    require(all(type(n) is int and 60 <= n <= 30 * 86400 for n in (response, *windows)),
            "invalid court/Agreement timing")
    return response, windows


def deploy_disputes(runtime, artifacts_dir, output, token, agreement, deployer, admin, profile):
    """Return {deployments, keeperCourtId, supportContracts} for a fresh owned run.

    The caller owns impersonation and must withhold the endpoint from users until
    seeding completes. Deployers/admin here are local synthetic test actors.
    """
    require(isinstance(runtime, OwnedAnvil), "a process-owned Anvil is required")
    runtime.assert_owned()
    token, agreement, deployer, admin = map(address, (token, agreement, deployer, admin))
    require(len({token, agreement, deployer, admin}) == 4, "separate protocol addresses and actors required")
    response, windows = _timing(profile)
    out = Path(output)
    abi_dir = out / "abi"
    require(out.resolve() == Path(runtime.output).resolve() and not abi_dir.is_symlink()
            and (not abi_dir.exists() or abi_dir.is_dir()),
            "ABI output must belong to the owned runtime")
    artifacts = {name: _load(artifacts_dir, name) for name in ARTIFACTS}
    require(all(not (abi_dir / f"{name}.json").exists() for name in MANIFEST_NAMES),
            "refusing to overwrite existing Disputes ABIs")
    require(_words(runtime, token, "parentToken()") == (int(HNY_PARENT, 16),)
            and _words(runtime, token, "parentSnapShotBlock()") == (PIN - 1,),
            "Disputes requires the separate snapshot clone")
    require(_hex(runtime.read("eth_getCode", [token, hex(PIN)])) == "0x"
            and _hex(runtime.read("eth_getCode", [agreement, hex(PIN)])) == "0x"
            and _hex(runtime.read("eth_getCode", [agreement, "latest"])) != "0x",
            "Demo Honey and Agreement must be fresh on the local chain")

    mined = {}

    def create(label, artifact, types="", *args):
        bytecode = artifacts[artifact][0]
        data = bytecode + (_abi(types, *args)[2:] if types else "")
        receipt = runtime.send(f"Disputes create {label}", deployer, data, None)
        deployed = address(receipt["contractAddress"])
        require(_hex(runtime.read("eth_getCode", [deployed, "latest"])) != "0x", f"no runtime for {label}")
        mined[label] = (deployed, receipt["transactionHash"])
        return deployed

    def tx(sender, target, signature, *args):
        require(target in {addr for addr, _ in mined.values()}, "Disputes only configures its own creations")
        return runtime.send(f"Disputes {signature}", sender, _call_data(signature, *args), target)

    def match(target, signature, desired, *args):
        expected = tuple(int(v, 16) if isinstance(v, str) else int(v) for v in desired)
        require(_words(runtime, target, signature, *args) == expected, f"readback failed: {signature}")

    extra = _abi("uint256,uint256,uint256", KEEPER_COURT_ID, 3, 1)
    core_logic = create("CoreImplementation", "KlerosCore")
    core = create("KlerosCore", "UUPSProxy", "address,bytes", core_logic, "0x")
    kit_logic = create("KitImplementation", "DisputeKit")
    kit = create("DisputeKit", "UUPSProxy", "address,bytes", kit_logic,
                 _call_data("initialize(address,address,address)", admin, core, WXDAI))
    rng = create("BlockHashRNG", "BlockHashRNG", "address,address,uint256", deployer, ZERO, 30)
    sortition_logic = create("SortitionImplementation", "SortitionModule")
    sortition = create("SortitionModule", "UUPSProxy", "address,bytes", sortition_logic,
                       _call_data("initialize(address,address,uint256,uint256,address,uint256,uint256)",
                                  admin, core, 18, 300, rng, MAX_UINT, MAX_UINT))
    tx(deployer, rng, "changeConsumer(address)", sortition)
    tx(deployer, rng, "changeOwner(address)", admin)
    rates = create("RatesConverter", "RatesConverter")
    tx(deployer, rates, "changeCurrencyRates(address,uint64,uint8)", token, ETHER // 100, 18)
    tx(deployer, rates, "changeOwner(address)", admin)
    params = (MIN_STAKE, ALPHA, PER_SEAT_FEE, JUMP)
    tx(deployer, core,
       "initialize(address,address,address,address,address,bool,uint256[4],uint256[4],bytes,address,address,address,address)",
       admin, admin, token, ZERO, kit, False, params, windows, _abi("uint256", 5), sortition, WXDAI, ZERO, rates)
    tx(admin, core, "changeAcceptedFeeTokens(address,bool)", token, True)

    adapter = create("KlerosAgreementAdapter", "KlerosAgreementAdapter", "address,address,address,bytes",
                     core, token, agreement, extra)
    id_adapter = create("IdentityAdapter", "IdentityAdapter", "address,address,bytes,uint64,address",
                        core, token, extra, 3600, admin)
    stake = create("StakeRegistry", "StakeRegistry", "address,address", token, admin)
    identities = create("OptimisticIdentityRegistry", "OptimisticIdentityRegistry",
                        "address,address,uint256,uint256,uint256,uint64,uint64,uint64",
                        stake, id_adapter, BOND, BOND, BOND, 1800, response, 7 * 86400)
    eligibility = create("IdentityRegistryEligibility", "IdentityRegistryEligibility",
                         "address,address,uint96,uint96", identities, ZERO, KEEPER_COURT_ID, KEEPER_COURT_ID)
    weight = create("HoneyStakeWeightStrategy", "HoneyStakeWeightStrategy", "uint96,uint96,address",
                    KEEPER_COURT_ID, KEEPER_COURT_ID, eligibility)
    tx(admin, stake, "setManager(address,bool)", identities, True)
    tx(admin, core, "changeCourtParameters(uint96,bool,uint256,uint256,uint256,uint256,uint256[4],address)",
       KEEPER_COURT_ID, False, *params, windows, eligibility)
    tx(admin, sortition, "changeStakeWeightStrategy(address)", weight)

    for target, sig, desired, args in (
        (core, "owner()", (admin,), ()), (core, "guardian()", (admin,), ()),
        (core, "pinakion()", (token,), ()), (core, "sortitionModule()", (sortition,), ()),
        (core, "disputeKits(uint256)", (kit,), (1,)), (core, "acceptedFeeTokens(address)", (True,), (token,)),
        (core, "getTimesPerPeriod(uint96)", windows, (KEEPER_COURT_ID,)),
        (core, COURTS_GETTER, (0, MIN_STAKE, ALPHA, PER_SEAT_FEE, eligibility), (KEEPER_COURT_ID,)),
        (kit, "owner()", (admin,), ()), (sortition, "owner()", (admin,), ()),
        (sortition, "rng()", (rng,), ()), (sortition, "stakeWeightStrategy()", (weight,), ()),
        (rng, "owner()", (admin,), ()), (rng, "consumer()", (sortition,), ()),
        (rates, "owner()", (admin,), ()), (adapter, "core()", (core,), ()),
        (adapter, "agreement()", (agreement,), ()), (adapter, "honey()", (token,), ()),
        (adapter, "getDisputeFees()", (adapter, token, 9 * ETHER), ()),
        (id_adapter, "klerosCore()", (core,), ()), (id_adapter, "feeToken()", (token,), ()),
        (id_adapter, "owner()", (admin,), ()), (id_adapter, "arbitrationCost()", (9 * ETHER,), ()),
        (stake, "stakeToken()", (token,), ()), (stake, "owner()", (admin,), ()),
        (stake, "managers(address)", (True,), (identities,)),
        (identities, "stakeRegistry()", (stake,), ()), (identities, "arbitrator()", (id_adapter,), ()),
        (identities, "responseDuration()", (response,), ()),
        (eligibility, "identityRegistry()", (identities,), ()), (eligibility, "delegationRegistry()", (ZERO,), ()),
        (eligibility, "humanCourtId()", (KEEPER_COURT_ID,), ()),
        (eligibility, "isEligible(address,uint96)", (False,), (deployer, KEEPER_COURT_ID)),
    ):
        match(target, sig, desired, *args)
    runtime.assert_owned()

    # ABI paths and hashes describe the callable implementations behind proxies.
    abi_dir.mkdir(exist_ok=True)
    records = {}
    for name in MANIFEST_NAMES:
        addr, creation_tx = mined[name]
        path = Path("abi") / f"{name}.json"
        encoded = (json.dumps(artifacts[name][1], indent=2) + "\n").encode()
        with (out / path).open("xb") as stream:
            stream.write(encoded)
        records[name] = {"address": addr, "creationTx": creation_tx, "abi": path.as_posix(),
                         "abiSha256": hashlib.sha256(encoded).hexdigest()}
    return {"deployments": records, "keeperCourtId": KEEPER_COURT_ID,
            "supportContracts": {name: addr for name, (addr, _) in mined.items() if name not in records}}
