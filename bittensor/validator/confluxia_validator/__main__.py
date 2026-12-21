"""Command line of the Confluxia validator."""
import argparse
import re
import sys
from pathlib import Path

import bittensor as bt

from .api import CHAIN, HOTKEY, NETUID, NETWORK, WALLET, WALLET_PATH, Error
from .validator import check, run


def name(value):
    if not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", value):
        raise argparse.ArgumentTypeError("Use a wallet or key name, not a path.")
    return value


def parser():
    cli = argparse.ArgumentParser(
        prog="confluxia-validator", description=f"Commit SN{NETUID} weights once per epoch · Bittensor {NETWORK} ({CHAIN})")
    cli.add_argument("--wallet", type=name, default=WALLET,
                     help="Bittensor wallet (coldkey) name (default: %(default)s, or CONFLUXIA_WALLET)")
    cli.add_argument("--hotkey", type=name, default=HOTKEY,
                     help="Hotkey name (default: %(default)s, or CONFLUXIA_HOTKEY)")
    cli.add_argument("--wallet-path", default=WALLET_PATH,
                     help="Wallet directory (default: %(default)s, or CONFLUXIA_WALLET_PATH)")
    cli.add_argument("--dry-run", action="store_true", help="Show the weights once without committing them")
    cli.add_argument("--once", action="store_true", help="Commit for the current epoch, then stop")
    cli.add_argument("--check", action="store_true",
                     help="Recalculate the last finished epoch without committing. Needs a validator hotkey.")
    cli.add_argument("--epoch-block", type=int, help="With --check: an earlier epoch's closing block")
    cli.add_argument("--transactions", action="store_true", help="With --check: list every scored transaction")
    return cli


def main():
    args = parser().parse_args()
    try:
        path = Path(args.wallet_path).expanduser()
        where = f"hotkey '{args.hotkey}' of wallet '{args.wallet}' in {path}"
        if not (path / args.wallet / "hotkeys" / args.hotkey).is_file():
            raise Error(f"Cannot find {where}. The defaults are wallet '{WALLET}' and hotkey '{HOTKEY}'. "
                        "Pass --wallet and --hotkey, or set CONFLUXIA_WALLET and CONFLUXIA_HOTKEY in the "
                        "environment or in .env. `btcli wallet list` shows your wallets.")
        wallet = bt.Wallet(name=args.wallet, hotkey=args.hotkey, path=str(path))
        try:
            wallet.hotkey
        except (ValueError, OSError, RuntimeError) as exc:
            raise Error(f"Cannot read {where} ({type(exc).__name__}). Check the file's permissions and format.") from exc
        if args.check:
            check(wallet, args.epoch_block, args.transactions)
            return 0
        run(wallet, args.dry_run, args.once)
    except KeyboardInterrupt:
        print("Stopped.", file=sys.stderr)
        return 130
    except Exception as exc:
        print(f"Error: {exc if isinstance(exc, Error) else f'{type(exc).__name__}: {exc}'}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
