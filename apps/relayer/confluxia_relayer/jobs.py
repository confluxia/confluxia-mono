"""Checking an assigned withdrawal, accepting it and submitting it."""
import time

from eth_abi import decode, encode
from eth_account.messages import encode_defunct
from eth_utils import keccak, to_checksum_address

from .api import api
from .settings import CHAIN, POOLS, Error

WITHDRAW = "withdraw(bytes,bytes32,bytes32,address,address,uint256,uint256)"
FEE_BPS = 5


def calldata(signature, *args):
    types = signature.split("(")[1][:-1]
    return "0x" + (keccak(text=signature)[:4] + encode(types.split(",") if types else [], args)).hex()


def validate(job, manager, operator):
    """Check the assignment and return the message that accepts it."""
    if (job["manager"] != manager.lower() or job["pool"] not in POOLS
            or int(job["fee"]) != POOLS[job["pool"]] * FEE_BPS // 10000
            or not time.time() + 10 < job["deadline"] <= time.time() + 125):
        raise Error("Invalid assignment.")
    fields = ("Confluxia relay v1", str(CHAIN), job["manager"], job["id"], job["pool"], job["nullifier"],
              job["recipient"], operator.lower(), job["fee"], str(job["deadline"]), job["digest"])
    if any("|" in field for field in fields):
        raise Error("Invalid assignment field.")
    return encode_defunct(text="|".join(fields))


def verify(job, operator, data):
    """The call to send must be the assigned withdrawal that pays this operator."""
    raw = bytes.fromhex(data[2:])
    if keccak(raw).hex() != job["digest"]:
        raise Error("Proof digest mismatch.")
    proof = decode(WITHDRAW[9:-1].split(","), raw[4:])[0]
    root = decode(WITHDRAW[9:-1].split(","), raw[4:])[1]
    expected = calldata(WITHDRAW, proof, root, bytes.fromhex(job["nullifier"][2:]), job["recipient"],
                        operator, int(job["fee"]), 0)
    if expected != data or len(proof) != 256 or job["deadline"] <= time.time():
        raise Error("Unexpected or expired withdrawal.")


def submit(job, evm, rpc, account, manager, max_gas_wei):
    signed = account.sign_message(validate(job, manager, account.address))
    data = api("relay/accept", {"id": job["id"], "recipient": job["recipient"],
                                "signature": "0x" + bytes(signed.signature).hex()})["calldata"]
    verify(job, account.address, data)
    preview = evm.prepare_transaction(rpc, account.address, to_checksum_address(job["pool"]), value_wei=0, data=data)
    if preview.chain_id != CHAIN or preview.gas * preview.gas_price_wei > max_gas_wei:
        raise Error("Wrong chain, or the gas is above --max-gas-tao. The job was skipped.")
    result = evm.send_transaction(rpc, account, preview, wait=True)
    if not result["success"]:
        raise Error(f"Transaction reverted: {result['tx_hash']}")
    return result["tx_hash"]
