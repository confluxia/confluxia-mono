"""Command line of the Confluxia relayer: fetch the backend's withdrawals and submit them."""
import argparse
import sys
import time
from decimal import Decimal
from pathlib import Path

import bittensor as bt
from eth_utils import to_checksum_address

from .api import api, miner_poll, private_poll
from .jobs import calldata, submit
from .settings import CHAIN, HOTKEY, MANAGER, NETUID, NETWORK, ORIGIN, WALLET, WALLET_PATH, Error, key_name, operator_account

POLL_SECONDS = 5  # The backend counts a relayer as offline after 30 seconds without a poll.


def parser():
    cli = argparse.ArgumentParser(
        prog="confluxia-relayer", description=f"Submit users' withdrawals for a fee · Bittensor {NETWORK} ({CHAIN})")
    cli.add_argument("--wallet", type=key_name, default=WALLET, help="Miner wallet, only used in public mode (default: %(default)s)")
    cli.add_argument("--hotkey", type=key_name, default=HOTKEY, help="Miner hotkey, only used in public mode (default: %(default)s)")
    cli.add_argument("--wallet-path", default=WALLET_PATH, help="Wallet directory, only used in public mode (default: %(default)s)")
    cli.add_argument("--manager", default=MANAGER, help="RelayerManager address (default: %(default)s)")
    cli.add_argument("--max-gas-tao", type=Decimal, default=Decimal("0.01"), help="Most gas per withdrawal (default: %(default)s)")
    cli.add_argument("--once", action="store_true", help="Handle at most one withdrawal, then stop")
    return cli


def open_hotkey(args):
    path = Path(args.wallet_path).expanduser()
    if not (path / args.wallet / "hotkeys" / args.hotkey).is_file():
        raise Error(f"Public mode needs a miner hotkey. Cannot find hotkey '{args.hotkey}' of wallet "
                    f"'{args.wallet}' in {path}. Pass --wallet and --hotkey.")
    return bt.Wallet(name=args.wallet, hotkey=args.hotkey, path=str(path)).hotkey


def step(args, rpc, account, hotkeys):
    """Poll once. Return what the relayer is doing, and the transaction if it sent one."""
    state = api("relay")
    if state["mode"] == "private":
        if state["private_relayer"] != account.address.lower():
            return "Relaying is private, and this is not the private relayer. Waiting.", None
        job, status = private_poll(account), "Serving as the private relayer."
    elif not state["open"]:
        return "Relaying is switched off by the admin. Waiting.", None
    else:
        if not hotkeys:
            hotkeys.append(open_hotkey(args))
        job, status = miner_poll(hotkeys[0], account), "Serving as a miner's relayer."
    if not job:
        return status, None
    return status, submit(job, bt.evm, rpc, account, args.manager, int(args.max_gas_tao * 10**18))


def main():
    args = parser().parse_args()
    try:
        account = operator_account()
        rpc = bt.evm.EvmRpc(ORIGIN + "/rpc")
        if rpc.chain_id() != CHAIN or int(rpc.call("eth_call", [
                {"to": to_checksum_address(args.manager), "data": calldata("NETUID()")}, "latest"]), 16) != NETUID:
            raise Error("Wrong chain or manager subnet.")
        print(f"Relayer {account.address} on {ORIGIN}.", flush=True)
        hotkeys, last = [], None
        while True:
            try:
                status, tx = step(args, rpc, account, hotkeys)
                if status != last:
                    print(status, flush=True)
                    last = status
                if tx:
                    print(f"Relayed: {tx}", flush=True)
                    if args.once:
                        return 0
            except Exception as exc:
                if args.once:
                    raise
                print(f"{exc if isinstance(exc, Error) else f'{type(exc).__name__}: {exc}'} Retrying.", flush=True)
                last = None
            time.sleep(POLL_SECONDS)
    except KeyboardInterrupt:
        print("Stopped.", file=sys.stderr)
        return 130
    except Exception as exc:
        print(f"Error: {exc if isinstance(exc, Error) else f'{type(exc).__name__}: {exc}'}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
