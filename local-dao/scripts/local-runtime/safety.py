"""Owned loopback Anvil and a pinned, read-only archive gateway. No signers."""
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PIN = 49_449_952
PIN_HASH = "0x2d4f56656f3bc15867e74212bf823a0e597562107c48d95a6b1247babe1cd01f"
CHAIN = 31337


class Rejected(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise Rejected(message)


def local_url(url):
    # Literal IPv4 only: no DNS, aliases, credentials, paths, redirects or proxy routing.
    require(isinstance(url, str) and re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", url),
            "local RPC must be literal http://127.0.0.1:<high-port>")
    port = int(url.rsplit(":", 1)[1])
    require(49152 <= port <= 65535, "local RPC requires a high port (49152..65535)")
    require(url == f"http://127.0.0.1:{port}", "noncanonical local RPC URL")
    return port


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise Rejected("RPC redirects are forbidden")


def rpc(url, method, params):
    request = urllib.request.Request(url, json.dumps({
        "jsonrpc": "2.0", "id": 1, "method": method, "params": params,
    }).encode(), {"Content-Type": "application/json"})
    # Never inherit proxy or authentication configuration from the shell.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=30) as response:
        value = json.load(response)
    require(isinstance(value, dict) and value.get("id") == 1, "invalid RPC response")
    if "error" in value:
        error = value["error"]
        message = error.get("message", "") if isinstance(error, dict) else ""
        raise Rejected(f"RPC {method} failed: {str(message)[:350]}")
    require("result" in value, f"RPC {method} omitted result")
    return value["result"]


def pinned_request(method, params):
    """Fail closed before network I/O. Anvil cannot forward a write upstream."""
    require(isinstance(params, list), "RPC params must be a list")
    if method == "eth_chainId" and not params:
        return params
    if method == "eth_getBlockByNumber" and len(params) == 2:
        require(params[0] == hex(PIN) and type(params[1]) is bool, "archive header must match pin")
        return params
    if method == "eth_getBlockByHash" and len(params) == 2:
        require(params[0] == PIN_HASH and type(params[1]) is bool, "archive hash must match pin")
        return params
    lengths = {"eth_getBalance": 2, "eth_getCode": 2, "eth_getTransactionCount": 2,
               "eth_getStorageAt": 3}
    require(method in lengths and len(params) == lengths[method], "upstream RPC method forbidden")
    require(params[-1] in (hex(PIN), {"blockHash": PIN_HASH}, {
        "blockHash": PIN_HASH, "requireCanonical": True,
    }), "archive state request must match pin")
    return params


class Archive:
    def __init__(self, url):
        parsed = urllib.parse.urlsplit(url)
        require(parsed.scheme == "https" and parsed.hostname and not parsed.username
                and not parsed.password and not parsed.query and not parsed.fragment
                and parsed.path in ("", "/") and parsed.port in (None, 443),
                "archive must be an unauthenticated HTTPS origin (no key/path/query)")
        self.url = url
        self.counts = Counter()
        self.responses = {}

    def call(self, method, params):
        params = pinned_request(method, params)
        # Request validation precedes caching. Every state lookup is immutable at this pin.
        cache_key = (method, json.dumps(params, sort_keys=True, separators=(",", ":")))
        cacheable = method in {"eth_getBalance", "eth_getCode", "eth_getTransactionCount", "eth_getStorageAt"}
        if cacheable and cache_key in self.responses:
            return self.responses[cache_key]
        for retry in range(3):
            try:
                result = rpc(self.url, method, params)
                break
            except (urllib.error.URLError, TimeoutError) as error:
                if retry == 2 or (isinstance(error, urllib.error.HTTPError)
                                  and error.code not in (429, 500, 502, 503, 504)):
                    raise
                time.sleep(0.25 * (retry + 1))
        self.counts[method] += 1
        if method == "eth_chainId":
            require(int(result, 16) == 100, "upstream is not Gnosis chain 100")
        if method in ("eth_getBlockByNumber", "eth_getBlockByHash"):
            require(result and result["hash"] == PIN_HASH and int(result["number"], 16) == PIN,
                    "upstream block hash/number does not match pin")
        if cacheable and len(self.responses) < 8192:
            self.responses[cache_key] = result
        return result

    def verify(self):
        self.call("eth_chainId", [])
        return self.call("eth_getBlockByNumber", [hex(PIN), False])


def matches_target(actual, expected):
    if expected is None:
        return actual is None
    return isinstance(actual, str) and actual.lower() == expected


def reserve_port():
    # Never probe, attach to, or kill another runtime. An exclusive bind chooses a free high port.
    for _ in range(100):
        sock = socket.socket()
        port = 49152 + secrets.randbelow(16384)
        try:
            sock.bind(("127.0.0.1", port))
            return sock, port
        except OSError as error:
            sock.close()
            if error.errno not in (48, 98):  # EADDRINUSE on macOS / Linux
                raise
    raise Rejected("no unused high loopback port available")


class Gateway:
    def __init__(self, archive):
        self.archive = archive
        self.path = "/" + secrets.token_hex(24)
        gateway = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                request_id = None
                try:
                    require(self.path == gateway.path, "unknown archive gateway path")
                    size = int(self.headers.get("Content-Length", "0"))
                    require(0 < size <= 65536, "invalid archive request size")
                    request = json.loads(self.rfile.read(size))
                    require(isinstance(request, dict), "batch archive requests forbidden")
                    request_id = request.get("id")
                    result = gateway.archive.call(request["method"], request.get("params", []))
                    response = {"jsonrpc": "2.0", "id": request_id, "result": result}
                except (Rejected, OSError, ValueError, KeyError, TypeError):
                    response = {"jsonrpc": "2.0", "id": request_id,
                                "error": {"code": -32000, "message": "pinned archive request rejected or unavailable"}}
                data = json.dumps(response).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                try:
                    self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        reservation, port = reserve_port()
        reservation.close()
        # No reuse_address: a bind race fails rather than attaching to another process.
        self.server = ThreadingHTTPServer(("127.0.0.1", port), Handler, bind_and_activate=False)
        self.server.allow_reuse_address = False
        try:
            self.server.server_bind()
            self.server.server_activate()
        except BaseException:
            self.server.server_close()
            raise
        self.url = f"http://127.0.0.1:{port}{self.path}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


def child_environment():
    # Explicit environment, no wallet/RPC/proxy/Foundry configuration inherited.
    return {"PATH": os.environ.get("PATH", os.defpath), "LANG": "C", "LC_ALL": "C"}


def listener_owned(process, port):
    require(process is not None and process.poll() is None, "owned Anvil process is not alive")
    result = subprocess.run(["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-Fpn"],
                            capture_output=True, text=True, timeout=5, env=child_environment())
    lines = result.stdout.splitlines()
    require(result.returncode == 0 and {v[1:] for v in lines if v.startswith("p")} == {str(process.pid)}
            and {v[1:] for v in lines if v.startswith("n")} == {f"127.0.0.1:{port}"},
            "RPC listener is not exclusively the Anvil process we started")


def validate_runtime(chain, evm_chain, metadata, head, instance=None, expected_head=None):
    require(int(chain, 16) == CHAIN and int(evm_chain, 16) == CHAIN,
            "runtime must report AND execute CHAINID 31337")
    require(str(metadata.get("clientVersion", "")).lower().startswith("anvil"), "runtime is not Anvil")
    require(isinstance(metadata.get("instanceId"), str) and metadata["instanceId"], "missing runtime instance ID")
    fork = metadata.get("forkedNetwork", {})
    require(fork.get("chainId") in (100, CHAIN) and fork.get("forkBlockNumber") == PIN
            and fork.get("forkBlockHash") == PIN_HASH, "runtime has wrong upstream fork")
    if instance is not None:
        require(metadata["instanceId"] == instance, "stale/reset/replaced runtime instance")
    expected_head = expected_head or (PIN, PIN_HASH)
    require((int(head["number"], 16), head["hash"]) == expected_head,
            "runtime is stale/reused or advanced outside this runner")


class OwnedAnvil:
    """No attach/resume API. Every mutation requires a live child, listener and chain checkpoint."""
    def __init__(self, archive, output):
        self.archive, self.output = archive, output
        self.process = self.gateway = self.log = None
        self.instance = None
        self.head = (PIN, PIN_HASH)
        self.receipts = []
        self.closed = False

    def __enter__(self):
        try:
            for binary in ("anvil", "cast", "lsof"):
                require(shutil.which(binary), f"missing executable: {binary}")
            self.archive.verify()
            self.gateway = Gateway(self.archive)
            reservation, port = reserve_port()
            self.url = f"http://127.0.0.1:{port}"
            self.log = (self.output / "anvil.log").open("xb")
            args = ["anvil", "--host", "127.0.0.1", "--port", str(port), "--chain-id", str(CHAIN),
                    "--fork-url", self.gateway.url, "--fork-block-number", str(PIN),
                    "--accounts", "0", "--gas-price", "0", "--base-fee", "0", "--hardfork", "cancun",
                    "--no-storage-caching", "--disable-default-create2-deployer", "--no-cors", "--quiet",
                    "--retries", "0", "--timeout", "30000"]
            reservation.close()
            self.process = subprocess.Popen(args, cwd=self.output, env=child_environment(),
                                            stdin=subprocess.DEVNULL, stdout=self.log, stderr=self.log)
            deadline = time.monotonic() + 60
            while True:
                require(self.process.poll() is None, "Anvil exited at startup; see anvil.log")
                try:
                    # Binding ownership is checked before the first RPC request.
                    listener_owned(self.process, port)
                except (Rejected, OSError):
                    if time.monotonic() >= deadline:
                        raise
                    time.sleep(0.1)
                    continue
                # Once the child owns the listener, identity failures are final, not readiness retries.
                metadata = self.assert_owned()
                self.instance = metadata["instanceId"]
                return self
        except BaseException:
            self.close()
            raise

    def read(self, method, params):
        require(method in {"eth_chainId", "eth_call", "eth_getCode", "eth_getBalance",
                           "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_getTransactionByHash",
                           "eth_getBlockByNumber", "anvil_metadata", "anvil_dumpState"}, "read method forbidden")
        local_url(self.url)
        require(not self.closed, "runtime is stopped")
        return rpc(self.url, method, params)

    def assert_owned(self):
        port = local_url(self.url)
        require(not self.closed, "runtime is stopped")
        listener_owned(self.process, port)
        metadata = self.read("anvil_metadata", [])
        head = self.read("eth_getBlockByNumber", ["latest", False])
        chain = self.read("eth_chainId", [])
        # Creation eth_call executes CHAINID/MSTORE/RETURN without persisting code or state.
        evm_chain = self.read("eth_call", [{"data": "0x4660005260206000f3"}, "latest"])
        validate_runtime(chain, evm_chain, metadata, head, self.instance, self.head)
        return metadata

    def mutate(self, method, params):
        require(method in {"anvil_impersonateAccount", "anvil_stopImpersonatingAccount",
                           "anvil_setNextBlockBaseFeePerGas", "anvil_setBalance", "evm_snapshot", "evm_setNextBlockTimestamp"}, "mutation method forbidden")
        if method == "anvil_setBalance":
            require(isinstance(params, list) and len(params) == 2
                    and isinstance(params[0], str) and re.fullmatch(r"0x(?!0{40}$)[0-9a-f]{40}", params[0])
                    and params[1] == hex(10**18), "expected a disposable local wallet and fixed gas balance")
        if method == "evm_setNextBlockTimestamp":
            require(isinstance(params, list) and len(params) == 1 and type(params[0]) is int,
                    "expected a local timestamp")
            head_timestamp = int(self.read("eth_getBlockByNumber", ["latest", False])["timestamp"], 16)
            require(head_timestamp <= params[0] <= head_timestamp + 7 * 24 * 60 * 60,
                    "local test time advance outside allowed window")
        self.assert_owned()
        return rpc(self.url, method, params)

    def send(self, label, sender, data, to):
        self.mutate("anvil_setNextBlockBaseFeePerGas", ["0x0"])
        self.assert_owned()
        require(isinstance(sender, str) and re.fullmatch(r"0x[0-9a-f]{40}", sender), "invalid local sender")
        require(to is None or (isinstance(to, str) and re.fullmatch(r"0x[0-9a-f]{40}", to)), "invalid local target")
        tx = {"from": sender, "data": data, "value": "0x0", "gas": hex(12_000_000),
              "gasPrice": "0x0", "chainId": hex(CHAIN),
              "nonce": self.read("eth_getTransactionCount", [sender, "latest"])}
        self.assert_owned()
        if to is not None:
            tx["to"] = to
        tx_hash = rpc(self.url, "eth_sendTransaction", [tx])
        deadline = time.monotonic() + 60
        while True:
            listener_owned(self.process, local_url(self.url))
            try:
                receipt = self.read("eth_getTransactionReceipt", [tx_hash])
            except Rejected as error:
                if not str(error).startswith("RPC eth_getTransactionReceipt failed:"):
                    raise
                # Anvil can briefly query its fork backend while the tx is pending.
                # Retry just the receipt on the same owned listener, not the send.
                receipt = None
            if receipt is not None:
                break
            require(time.monotonic() < deadline, f"receipt timeout for {label}")
            time.sleep(0.1)
        # Save real receipts even if a subsequent assertion fails; no success bundle in that case.
        self.receipts.append({"label": label, "request": tx, "receipt": receipt})
        (self.output / "receipts.json").write_text(json.dumps(self.receipts, indent=2) + "\n")
        require(receipt["transactionHash"] == tx_hash and int(receipt["status"], 16) == 1,
                f"transaction failed: {label}")
        actual_to = receipt.get("to")
        require(receipt["from"].lower() == sender and
                matches_target(actual_to, to),
                "receipt sender/target mismatch")
        if to is None:
            created = receipt.get("contractAddress")
            require(isinstance(created, str) and re.fullmatch(r"0x[0-9a-fA-F]{40}", created)
                    and int(created, 16) > 0, "contract creation receipt lacks deployment address")
            require(self.read("eth_getCode", [created, receipt["blockNumber"]]) != "0x"
                    and self.read("eth_getCode", [created, hex(self.head[0])]) == "0x",
                    "contract creation receipt does not bind fresh code")
        actual = self.read("eth_getTransactionByHash", [tx_hash])
        require(actual["hash"] == tx_hash and actual["blockHash"] == receipt["blockHash"]
                and actual["from"].lower() == sender and matches_target(actual.get("to"), to)
                and actual["input"] == data and int(actual["chainId"], 16) == CHAIN
                and int(actual["gasPrice"], 16) == int(actual["value"], 16) == 0
                and actual["nonce"] == tx["nonce"] and int(receipt["effectiveGasPrice"], 16) == 0,
                "mined transaction differs from local request")
        self.receipts[-1]["transaction"] = actual
        (self.output / "receipts.json").write_text(json.dumps(self.receipts, indent=2) + "\n")
        block = self.read("eth_getBlockByNumber", [receipt["blockNumber"], False])
        require(int(block["number"], 16) == self.head[0] + 1 and block["parentHash"] == self.head[1]
                and block["hash"] == receipt["blockHash"] and block["transactions"] == [tx_hash],
                "runtime changed outside runner during transaction")
        self.head = (int(block["number"], 16), block["hash"])
        self.assert_owned()
        return receipt

    def close(self):
        self.closed = True
        if self.process is not None and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=5)
        if self.log is not None:
            self.log.close()
        if self.gateway is not None:
            self.gateway.close()
            self.gateway = None

    def __exit__(self, *exc):
        self.close()
