"""Settings and requests to the Confluxia API."""
import json
import os
import re
import time
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import UUID

ORIGIN = "https://app.confluxia.io"
NETWORKS = {945: "test", 964: "finney"}


def raw_setting(name):
    """Read NAME from the environment, then from .env in the current directory."""
    value = os.environ.get(name, "").strip()
    if not value and Path(".env").is_file():
        for line in Path(".env").read_text().splitlines():
            key, _, found = line.partition("=")
            if key.strip() == name:
                value = found.split("#")[0].strip()
    return value


def key_name_setting(name, default):
    """A wallet or key name from the environment or .env. It becomes the default of the matching option."""
    value = raw_setting(name)
    if not value:
        return default
    if not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", value):
        raise SystemExit(f"Error: {name} must be a wallet or key name, not a path.")
    return value


def setting(name, default, maximum):
    value = raw_setting(name)
    if not value:
        return default
    if not value.isascii() or not value.isdigit() or not 0 < int(value) <= maximum:
        raise SystemExit(f"Error: {name} must be a whole number from 1 to {maximum}.")
    return int(value)


CHAIN = setting("CONFLUXIA_CHAIN_ID", 945, 2**63 - 1)
NETUID = setting("CONFLUXIA_NETUID", 727, 2**16 - 1)
if CHAIN not in NETWORKS:
    raise SystemExit("Error: CONFLUXIA_CHAIN_ID must be 945 (testnet) or 964 (mainnet).")
NETWORK = NETWORKS[CHAIN]
# Defaults for --wallet (the coldkey wallet name), --hotkey and --wallet-path. The options still override them.
WALLET = key_name_setting("CONFLUXIA_WALLET", "validator")
HOTKEY = key_name_setting("CONFLUXIA_HOTKEY", "default")
WALLET_PATH = raw_setting("CONFLUXIA_WALLET_PATH") or "~/.bittensor/wallets"


class Error(Exception):
    pass


def relay_state():
    """Whether the admin has switched relaying off. None if the API does not say."""
    try:
        with urlopen(ORIGIN + "/api/v1/relay", timeout=30) as response:
            return json.load(response).get("open")
    except (HTTPError, OSError, ValueError):
        return None


def post(path, body):
    request = Request(ORIGIN + "/api/v1/" + path, data=json.dumps(body).encode(),
                      headers={"Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=30) as response:
            return json.load(response)
    except HTTPError as exc:
        if exc.code == 403:
            raise Error("The API does not accept this hotkey as a validator.") from None
        raise Error(f"API request failed (HTTP {exc.code}).") from None


def sign_challenge(key):
    """Prove to the API that this validator holds its hotkey."""
    challenge = post("auth/challenge", {"hotkey": key.ss58_address, "purpose": "validator_weights"})
    nonce = str(UUID(challenge["challenge_id"]))
    expires = int(datetime.fromisoformat(challenge["expires_at"]).timestamp())
    expected = "\n".join((
        "Confluxia authentication v1", f"Audience: {ORIGIN}", f"Chain ID: {CHAIN}",
        "Action: validator_weights", f"Hotkey: {key.ss58_address}", "EVM address: -",
        f"Nonce: {nonce}", f"Expires at: {expires}",
    ))
    # Sign only the message this request calls for, never whatever the server sends.
    if challenge["message"] != expected or not time.time() < expires <= time.time() + 330:
        raise Error("Unexpected or expired authentication challenge. Check the system clock.")
    signature = key.sign(expected.encode())
    if len(signature) != 64:
        raise Error("The API requires an sr25519 hotkey.")
    return {"challenge_id": nonce, "hotkey_signature": "0x" + bytes(signature).hex()}


def fetch_inputs(key, epoch_block=None):
    """The inputs of the latest finished epoch, or of an earlier one, signed for with the validator's hotkey."""
    query = "" if epoch_block is None else f"?epoch_block={int(epoch_block)}"
    return post("rewards/epoch" + query, sign_challenge(key))
