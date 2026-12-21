"""Network and key settings from the environment or .env."""
import os
import re
from pathlib import Path

from eth_account import Account

ORIGIN = "https://app.confluxia.io"
NETWORKS = {945: "test", 964: "finney"}
MANAGER = "0x65EdaFF20C2d253Ff229B0d10efeD72d0b7EB1FC"
POOLS = {  # Address to denomination in wei. Retired pools are included: their notes can still be withdrawn.
    "0xa633249b25c1900f6bbd8a3226de97d5e87c3f9c": 10**17,
    "0xd1b87d78700ad562921ffe11b84c4c24539aebbd": 10**18,
    "0xc555d965ee0ee6e7a2cf09acf070a0c9a7f74bbd": 10**19,
    "0xbc16c380eba8c054f37e12a37d039e6c6a1f41f1": 10**20,
    "0x59f9e2c91fdb976d2019ec727e686a78b6fa2be2": 10**21,
}


KEY_SETTING = "CONFLUXIA_EVM_PRIVATE_KEY"


class Error(Exception):
    pass


def raw_setting(name):
    """Read NAME from the environment, then from .env in the current directory."""
    value = os.environ.get(name, "").strip()
    if not value and Path(".env").is_file():
        for line in Path(".env").read_text().splitlines():
            key, _, found = line.partition("=")
            if key.strip() == name:
                value = found.split("#")[0].strip()
    return value


def key_name(value):
    if not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", value):
        raise ValueError("Use a wallet or key name, not a path.")
    return value


def operator_account():
    """The relayer's EVM account from its private key. The key is never printed, not even a malformed one."""
    key = raw_setting(KEY_SETTING).removeprefix("0x")
    if not key:
        raise Error(f"Set {KEY_SETTING} in the environment or in .env to the relayer's EVM private key.")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", key):
        raise Error(f"{KEY_SETTING} must be 64 hex characters, with or without 0x.")
    try:
        return Account.from_key(bytes.fromhex(key))
    except ValueError:
        raise Error(f"{KEY_SETTING} is not a valid private key.") from None


def number(name, default):
    value = raw_setting(name)
    if not value:
        return default
    if not value.isascii() or not value.isdigit() or int(value) <= 0:
        raise SystemExit(f"Error: {name} must be a positive whole number.")
    return int(value)


CHAIN = number("CONFLUXIA_CHAIN_ID", 945)
NETUID = number("CONFLUXIA_NETUID", 727)
if CHAIN not in NETWORKS:
    raise SystemExit("Error: CONFLUXIA_CHAIN_ID must be 945 (testnet) or 964 (mainnet).")
NETWORK = NETWORKS[CHAIN]
WALLET = raw_setting("CONFLUXIA_WALLET") or "miner"
HOTKEY = raw_setting("CONFLUXIA_HOTKEY") or "default"
WALLET_PATH = raw_setting("CONFLUXIA_WALLET_PATH") or "~/.bittensor/wallets"
