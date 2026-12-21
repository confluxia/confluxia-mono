"""Signed requests to the Confluxia backend, which hands out the withdrawals."""
import json
import time
from datetime import datetime
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import UUID

from eth_account.messages import encode_defunct

from .settings import CHAIN, ORIGIN, Error


def api(path, body=None):
    request = Request(ORIGIN + "/api/v1/" + path, data=json.dumps(body).encode() if body is not None else None,
                      headers={"Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=30) as response:
            return json.load(response)
    except HTTPError as exc:
        try:
            detail = json.load(exc).get("detail")
        except ValueError:
            detail = None
        raise Error(f"The backend refused {path} (HTTP {exc.code}): {detail if isinstance(detail, str) else ''}") from None


def check_message(challenge, purpose, hotkey, address):
    """Return the challenge's id and text. Only the expected message is ever signed."""
    nonce = str(UUID(challenge["challenge_id"]))
    expires = int(datetime.fromisoformat(challenge["expires_at"]).timestamp())
    expected = "\n".join((
        "Confluxia authentication v1", f"Audience: {ORIGIN}", f"Chain ID: {CHAIN}", f"Action: {purpose}",
        f"Hotkey: {hotkey}", f"EVM address: {address}", f"Nonce: {nonce}", f"Expires at: {expires}",
    ))
    if challenge["message"] != expected or not time.time() < expires <= time.time() + 330:
        raise Error("Unexpected or expired authentication challenge. Check the system clock.")
    return nonce, expected.encode()


def sign_evm(account, message):
    return "0x" + bytes(account.sign_message(encode_defunct(primitive=message)).signature).hex()


def private_poll(account):
    """The next job of our own relayer. The EVM key alone proves who is asking."""
    address = account.address.lower()
    challenge = api("relay/private/challenge", {"evm_address": address})
    nonce, message = check_message(challenge, "relay_private_poll", "-", address)
    return api("relay/private/poll", {"challenge_id": nonce, "evm_signature": sign_evm(account, message)})


def miner_poll(hotkey, account):
    """The next job of a miner's relayer, signed by its hotkey and its operator key."""
    address = account.address.lower()
    challenge = api("auth/challenge", {"purpose": "relay_poll", "hotkey": hotkey.ss58_address, "evm_address": address})
    nonce, message = check_message(challenge, "relay_poll", hotkey.ss58_address, address)
    return api("relay/poll", {"challenge_id": nonce, "evm_signature": sign_evm(account, message),
                              "hotkey_signature": "0x" + bytes(hotkey.sign(message)).hex()})
