"""Confluxia miner command line, Bittensor EVM testnet only."""
import argparse
import getpass
import re
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

import bittensor as bt
from eth_utils import is_address

from .api import CHAIN, HOTKEY, NETUID, NETWORK, WALLET, WALLET_PATH, Error, api, authenticate
from .wallets import open_hotkey
from .pools import MANAGER, POOLS, RETIRED, tao, transact


RELAYER_COMMANDS = ("collateral", "stake", "request-exit", "exit", "redeem")


def name(value):
    if not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", value):
        raise argparse.ArgumentTypeError("Use a wallet or key name, not a path.")
    return value


def tao_amount(maximum):
    def parse(value):
        try:
            amount = Decimal(value)
        except InvalidOperation:
            amount = Decimal(0)
        if not 0 < amount <= maximum:
            raise argparse.ArgumentTypeError(f"use a TAO amount above 0 and up to {maximum}")
        return amount
    return parse


def parser():
    cli = argparse.ArgumentParser(prog="confluxia", description=f"Confluxia · Bittensor {NETWORK} ({CHAIN})")
    sub = cli.add_subparsers(dest="command", required=True)
    for action, description in (
        ("collateral", f"Check SN{NETUID} prices, stake and capacity"),
        ("stake", f"Approve and stake existing SN{NETUID} alpha"),
        ("request-exit", "Start the current full exit timelock"),
        ("exit", "Release unlocked alpha"),
        ("redeem", "Exchange an unlocked position for its TAO after the subnet was dissolved"),
        ("deposit", "Deposit test TAO and save a private note"),
        ("withdraw", "Prove and withdraw with a private note"),
        ("link", "Link an EVM address to a miner hotkey"),
        ("enable-relayer", "Let this miner's linked addresses relay for users"),
        ("disable-relayer", "Stop new relay assignments for this miner"),
        ("status", "Show your linked wallets and volume"),
        ("leaderboard", "Show public hotkeys ranked by 24-hour volume"),
    ):
        cmd = sub.add_parser(action, help=description, description=description)
        if action == "leaderboard":
            cmd.add_argument("--limit", type=int, default=20, help="1–100, default 20")
            continue
        cmd.add_argument("--wallet", type=name, default=WALLET, help="Bittensor wallet name (default: %(default)s, or CONFLUXIA_WALLET)")
        cmd.add_argument("--wallet-path", default=WALLET_PATH, help="Wallet directory (default: %(default)s, or CONFLUXIA_WALLET_PATH)")
        if action in RELAYER_COMMANDS:
            cmd.add_argument("--manager", default=MANAGER, help="RelayerManager address (default: %(default)s)")
            if action == "collateral":
                cmd.add_argument("--evm", required=True, help="Public operator address")
            else:
                cmd.add_argument("--yes", "-y", action="store_true")
        if action == "stake":
            cmd.add_argument("--alpha-rao", type=int, required=True)
            cmd.add_argument("--min-shares", type=int, required=True)
        if action == "exit":
            cmd.add_argument("--min-alpha-rao", type=int,
                             help="Also exit if alpha was lost, for at least this much. Burns the whole position")
        if action == "redeem":
            cmd.add_argument("--min-tao", type=tao_amount(21_000_000), required=True,
                             help="Fail below this amount. `confluxia collateral` shows what can be redeemed")
        if action in ("link", "status", "enable-relayer", "disable-relayer"):
            cmd.add_argument("--hotkey", type=name, default=HOTKEY, help="Hotkey name (default: %(default)s, or CONFLUXIA_HOTKEY)")
        if action not in ("status", "collateral", "enable-relayer", "disable-relayer"):
            cmd.add_argument("--evm-key", type=name, help="Bittensor EVM key name (default for transactions)")
        if action == "link":
            cmd.add_argument("--evm", required=True, help="Public EVM address to link")
        if action in ("deposit", "withdraw"):
            cmd.add_argument("--pool", required=True,
                             choices=[p for p in POOLS if action == "withdraw" or p not in RETIRED])
            cmd.add_argument("--yes", "-y", action="store_true", help="Skip confirmation")
        if action == "deposit":
            cmd.add_argument("--out", help="New private note file (default: unique .note file)")
        if action == "withdraw":
            cmd.add_argument("--note", help="Note file or literal note. Omit for hidden input.")
            cmd.add_argument("--recipient", help="Destination EVM address (default: signing account)")
    return cli


def account_for(args):
    key = args.evm_key
    if args.command == "link":
        if not is_address(args.evm):
            raise Error("Expected an EVM address.")
        if not key:
            try:
                matches = [item.name for item in bt.evm.list_evm_keys(args.wallet, args.wallet_path)
                           if item.address.lower() == args.evm.lower()]
            except (ValueError, OSError):
                matches = []
            if not matches:
                return None  # The key is elsewhere. The miner signs for it in the browser.
            if len(matches) != 1:
                raise Error("Select the matching Bittensor EVM keystore with --evm-key NAME.")
            key = name(matches[0])
    try:
        account = bt.evm.unlock_evm_key(key or "default", args.wallet, args.wallet_path)
    except (ValueError, FileNotFoundError) as exc:
        raise Error(f"Cannot unlock EVM key '{key or 'default'}' of wallet '{args.wallet}' in {args.wallet_path}. "
                    "Check the password, or pass --wallet and --evm-key. `btcli evm key list --wallet NAME` shows your keys.") from exc
    if args.command == "link" and account.address.lower() != args.evm.lower():
        raise Error("Selected EVM key does not own --evm.")
    return account


def run(args):
    if args.command == "leaderboard":
        if not 1 <= args.limit <= 100:
            raise Error("--limit must be between 1 and 100.")
        board = api(f"leaderboard?limit={args.limit}")
        if board["chain_id"] != CHAIN:
            raise Error("Unexpected leaderboard network.")
        def cell(value, width):
            return f"{'-' if value is None else value:>{width}}"
        print(f"{'Rank':>4}  {'UID':>5}  {'Bittensor hotkey':<48}  {'Volume (TAO, 24h)':>17}  {'Score (TAO)':>12}  {'Paid (TAO)':>12}")
        for i, row in enumerate(board["items"], 1):
            reward, actual = row.get("reward_wei"), row.get("actual_reward_wei")
            print(f"{i:>4}  {cell(row.get('uid'), 5)}  {row['hotkey']}  {tao(row['volume_wei']):>17}  "
                  f"{cell(reward and tao(reward), 12)}  {cell(actual and tao(actual), 12)}")
        if board.get("epoch_number"):
            print(f"Epoch {board['epoch_number']}: miners share all protocol fees collected in it, in proportion to their scores.")
        if not board["items"]:
            print("No linked miners with volume in the past 24 hours.")
        return

    args.wallet_path = str(Path(args.wallet_path).expanduser())
    if args.command in RELAYER_COMMANDS:
        from .relay import execute
        return execute(args, None if args.command == "collateral" else account_for(args))
    if args.command in ("deposit", "withdraw"):
        if args.command == "withdraw" and not args.note:
            if not sys.stdin.isatty():
                raise Error("Supply --note FILE or use an interactive terminal.")
            args.note = getpass.getpass("Withdrawal note (hidden): ")
        transact(args, account_for(args))
        return

    key = open_hotkey(args)
    print(f"Hotkey: {key.ss58_address}")
    if args.command == "link":
        account = account_for(args)
        result = authenticate(key, account, evm_address=args.evm)
        print(f"Linked {result['evm_address']} at {result['linked_at']}")
        return
    if args.command in ("enable-relayer", "disable-relayer"):
        result = authenticate(key, action=args.command.replace("-", "_"))
        print("Relaying is", "enabled" if result["relayer_enabled"] else "disabled", "for this miner.")
        return
    report = authenticate(key)
    tip = report["indexed_through"]
    print("Finalized block:", tip["block_number"] if tip else "pending")
    print("Volume (TAO)     Deposits     Withdrawals          Total")
    for label, totals in report["windows"].items():
        print(f"{label:<12}{tao(totals['deposit_wei']):>13}{tao(totals['withdrawal_wei']):>16}"
              f"{tao(totals['total_wei']):>15}")
    print("Linked wallets:", len(report["addresses"]))
    for row in report["addresses"]:
        print(f"  {row['evm_address']}   {tao(row['windows']['24h']['total_wei'])} TAO (24h)")


def main():
    try:
        run(parser().parse_args())
    except (KeyboardInterrupt, EOFError):
        print("Cancelled. Check already submitted transactions before retrying.", file=sys.stderr)
        return 130
    except Error as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    except (TimeoutError, ConnectionError, bt.evm.EvmRpcError) as exc:
        print(f"Network error: {exc}. Check transaction status before retrying.", file=sys.stderr)
        return 1
    except Exception as exc:
        # Never include the contents of notes or signing inputs in tracebacks.
        print(f"Command failed ({type(exc).__name__}). Check inputs and wallet configuration.", file=sys.stderr)
        return 1
    return 0
