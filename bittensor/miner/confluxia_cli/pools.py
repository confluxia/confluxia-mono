import json
import os
import re
import secrets
import subprocess
from pathlib import Path

from bittensor import evm
from eth_abi import encode
from eth_utils import keccak, to_checksum_address

from .api import CHAIN, NETWORK, ORIGIN, Error, api

POOLS = {
    "0.1": "0xA633249B25c1900f6bbD8A3226De97D5E87C3f9C",
    "1": "0xD1B87D78700aD562921FfE11b84C4c24539AebBD",
    "10": "0xC555D965eE0eE6e7A2cf09aCF070a0C9a7F74bbD",
    "100": "0xbC16C380Eba8C054F37e12A37D039E6c6A1f41F1",
    "1000": "0x59F9E2C91FDB976d2019ec727E686a78B6fa2Be2",
}
# Retired pools take no new deposits. Notes in them can still be withdrawn.
RETIRED = {"0.1"}
MANAGER = "0x65EdaFF20C2d253Ff229B0d10efeD72d0b7EB1FC"
ZERO = "0x" + "00" * 20


def tao(wei):
    whole, part = divmod(int(wei), 10**18)
    return f"{whole}.{part:018}".rstrip("0").rstrip(".")


def calldata(signature, *args):
    types = signature.split("(")[1][:-1]
    return "0x" + (keccak(text=signature)[:4] + encode(types.split(",") if types else [], args)).hex()


def require_node():
    needed = "Node.js 22.13 or newer is needed for local note and proof operations."
    try:
        found = subprocess.run(["node", "--version"], capture_output=True, text=True, timeout=30).stdout.strip()
    except FileNotFoundError:
        raise Error(f"{needed} Node.js was not found on PATH.") from None
    match = re.match(r"v(\d+)\.(\d+)\.", found)
    if not match or (int(match[1]), int(match[2])) < (22, 13):
        raise Error(f"{needed} Found {found or 'an unknown version'}.")


def helper(secret, **options):
    require_node()
    try:
        result = subprocess.run(
            ["node", str(Path(__file__).with_name("proof.cjs"))],
            input=json.dumps(dict(secret=secret.hex(), **options)), text=True,
            capture_output=True, timeout=240, env={"PATH": os.environ["PATH"]},
        )
    except subprocess.TimeoutExpired:
        raise Error("Local prover timed out. Check installed artifacts and available memory.") from None
    if result.returncode:
        raise Error("Local prover failed. Check Node.js, installed artifacts and available memory.")
    data = json.loads(result.stdout)
    if "error" in data:
        raise Error(data["error"])
    return data


def write_note(path, address, secret):
    path = Path(path).expanduser()
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise Error("Note file already exists. Choose a new --out path.") from None
    with os.fdopen(fd, "w") as f:
        f.write(f"confluxia-v1:{CHAIN}:{address}:0x{secret.hex()}\n")
        f.flush()
        os.fsync(f.fileno())
    print(f"Private withdrawal note saved to {path.absolute()}. Keep it safe.", flush=True)


def read_note(value, address):
    if not value.lower().startswith("confluxia-v1:"):
        path = Path(value.removeprefix("@")).expanduser()
        if path.is_file():
            value = path.read_text().strip()
    match = re.fullmatch(rf"confluxia-v1:{CHAIN}:(0x[0-9a-f]{{40}}):0x([0-9a-f]{{124}})", value.strip(), re.I)
    if not match or match[1].lower() != address.lower():
        raise Error("Expected a v1 note for this network matching --pool, or an existing note file.")
    return bytes.fromhex(match[2])


def leaves(address, count):
    if not 0 < count <= 2**20:
        raise Error("No usable deposits in this pool.")
    values = []
    while len(values) < count:
        start = len(values)
        limit = min(2048, count - start)
        batch = api(f"pools/{address}/deposits?start={start}&limit={limit}")
        if len(batch) != limit:
            raise Error("Incomplete deposit history. Wait for finalization and indexing.")
        for item in batch:
            if item["leafIndex"] != len(values) or not re.fullmatch("0x[0-9a-fA-F]{64}", item["commitment"]):
                raise Error("Invalid deposit history.")
            values.append(item["commitment"])
    return values


def transact(args, account):
    rpc = evm.EvmRpc(ORIGIN + "/rpc")
    if rpc.chain_id() != CHAIN:
        raise Error(f"Unexpected network. Expected Bittensor chain {CHAIN}.")
    address = POOLS[args.pool]
    block = hex(rpc.block_number())

    def read(method, *params):
        tx = {"to": address, "data": calldata(method, *params)}
        result = rpc.call("eth_call", [tx, block])
        if not re.fullmatch("0x[0-9a-fA-F]{64}", result):
            raise Error("Unexpected pool contract response.")
        return int(result, 16)

    value = 10**17 if args.pool == "0.1" else int(args.pool) * 10**18
    if read("denomination()") != value:
        raise Error("Pool denomination mismatch.")
    deposit = args.command == "deposit"
    if deposit:
        secret = secrets.token_bytes(62)
        commitment = int(helper(secret)["commitment"]).to_bytes(32)
        data = calldata("deposit(bytes32)", commitment)
    else:
        secret = read_note(args.note, address)
        recipient = to_checksum_address(args.recipient or account.address)
        if recipient == ZERO or read("levels()") != 20:
            raise Error("Invalid recipient or incompatible pool.")
        root = read("getLastRoot()")
        print("Reconstructing the tree and generating the proof locally…", flush=True)
        result = helper(secret, root=str(root), zero=str(read("ZERO_VALUE()")),
                        leaves=leaves(address, read("nextIndex()")), recipient=recipient)
        proof = bytes.fromhex(result["proof"].removeprefix("0x"))
        nullifier = int(result["nullifierHash"]).to_bytes(32)
        if len(proof) != 256 or read("isSpent(bytes32)", nullifier):
            raise Error("Invalid proof or already spent note.")
        data = calldata("withdraw(bytes,bytes32,bytes32,address,address,uint256,uint256)",
                        proof, root.to_bytes(32), nullifier, recipient, ZERO, 0, 0)
        print(f"Recipient: {recipient} (protocol fee may apply)")
    preview = evm.prepare_transaction(rpc, account.address, address,
                                      value_wei=value if deposit else 0, data=data)
    if preview.chain_id != CHAIN:
        raise Error("Unexpected chain ID.")
    print(f"Bittensor EVM {NETWORK} · {args.command} {args.pool} TAO · signer {account.address}")
    print(f"Estimated gas cost: {tao(preview.gas * preview.gas_price_wei)} TAO")
    if not args.yes and input("Submit transaction? [y/N] ").strip().lower() not in ("y", "yes"):
        raise Error("Cancelled.")
    if deposit:
        write_note(args.out or f"confluxia-{args.pool}-{secrets.token_hex(6)}.note", address, secret)
    tx_hash = evm.send_transaction(rpc, account, preview, wait=False)["tx_hash"]
    print(f"Submitted {tx_hash}", flush=True)
    receipt = rpc.wait_for_receipt(tx_hash, timeout=180)
    if int(receipt["status"], 16) != 1:
        raise Error("Transaction reverted.")
    print(f"Included in block {int(receipt['blockNumber'], 16)}. Allow time for finalization.")
