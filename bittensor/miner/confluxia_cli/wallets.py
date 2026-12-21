"""Opening the miner's hotkey, with errors that say what was tried and how to change it."""
from pathlib import Path

import bittensor as bt

from .api import Error

HELP = ("Pass --wallet and --hotkey, or set CONFLUXIA_WALLET and CONFLUXIA_HOTKEY in the environment or in .env. "
        "`btcli wallet list` shows your wallets.")


def open_hotkey(args):
    where = f"hotkey '{args.hotkey}' of wallet '{args.wallet}' in {args.wallet_path}"
    if not (Path(args.wallet_path) / args.wallet / "hotkeys" / args.hotkey).is_file():
        raise Error(f"Cannot find {where}. The defaults are wallet 'miner' and hotkey 'default'. {HELP}")
    try:
        return bt.Wallet(name=args.wallet, hotkey=args.hotkey, path=args.wallet_path).hotkey
    except (ValueError, OSError, RuntimeError) as exc:
        raise Error(f"Cannot read {where} ({type(exc).__name__}). Check the file's permissions and format.") from exc
