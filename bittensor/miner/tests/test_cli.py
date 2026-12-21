import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import bittensor as bt
from eth_account import Account
from eth_account.messages import encode_defunct

from confluxia_cli import account_for, parser, run
from confluxia_cli.api import Error, authenticate, ORIGIN
from confluxia_cli.pools import POOLS, ZERO, calldata, leaves, read_note, tao, transact, write_note


class MinerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = temp.name
        self.note = Path(self.directory) / "prove.txt"
        self.account = Account.create()

    @patch("confluxia_cli.bt.Wallet")
    @patch("confluxia_cli.api")
    def test_public_leaderboard(self, api, wallet):
        hotkey = "5" + "A" * 47
        api.return_value = {"chain_id": 945, "items": [
            {"hotkey": hotkey, "volume_wei": "100000000000000000", "uid": 7,
             "reward_wei": "2000000000000000", "actual_reward_wei": "1500000000000000"},
        ]}
        with patch("builtins.print") as output:
            run(parser().parse_args(["leaderboard", "--limit", "1"]))
        api.assert_called_once_with("leaderboard?limit=1")
        wallet.assert_not_called()
        output.assert_any_call(f"   1      7  {hotkey}                0.1         0.002        0.0015")

    def test_note(self):
        secret = os.urandom(62)
        write_note(self.note, POOLS["1"], secret)
        self.assertEqual(self.note.stat().st_mode & 0o777, 0o600)
        self.assertEqual(read_note(str(self.note), POOLS["1"]), secret)
        self.assertEqual(read_note(self.note.read_text(), POOLS["1"]), secret)
        with self.assertRaises(Error):
            write_note(self.note, POOLS["1"], secret)
        with self.assertRaises(Error):
            read_note(str(self.note), POOLS["10"])

    def test_link(self):
        wallet = bt.Wallet(name="miner", hotkey="default", path=self.directory)
        wallet.create_new_hotkey(suppress=True)
        info = bt.evm.create_evm_key("test", "miner", self.directory, password="test-only")
        args = parser().parse_args(["link", "--evm", info.address, "--wallet-path", self.directory])
        with patch.dict(os.environ, {"BT_WALLET_PASSWORD": "test-only"}):
            account = account_for(args)
        expiry = datetime.now(timezone.utc) + timedelta(seconds=280)
        nonce = str(uuid4())
        message = (f"Confluxia authentication v1\nAudience: {ORIGIN}\nChain ID: 945\nAction: attach_address\n"
                   f"Hotkey: {wallet.hotkey.ss58_address}\nEVM address: {info.address.lower()}\n"
                   f"Nonce: {nonce}\nExpires at: {int(expiry.timestamp())}")
        challenge = dict(challenge_id=nonce, expires_at=expiry.isoformat(), message=message)
        with patch("confluxia_cli.api.api", side_effect=[challenge, {}]) as request:
            authenticate(wallet.hotkey, account)
            path, data = request.call_args.args
            self.assertEqual(path, "miner/addresses")
            self.assertTrue(wallet.hotkey.verify(message.encode(), bytes.fromhex(data["hotkey_signature"][2:])))
            self.assertEqual(Account.recover_message(encode_defunct(text=message),
                             signature=data["evm_signature"]), account.address)
        challenge["message"] += "other data"
        with patch("confluxia_cli.api.api", return_value=challenge), self.assertRaises(Error):
            authenticate(wallet.hotkey, account)

    def test_link_signed_in_browser(self):
        """The EVM key is not in the keystore. The miner signs in the browser and pastes the signature."""
        import base64
        wallet = bt.Wallet(name="miner", hotkey="default", path=self.directory)
        wallet.create_new_hotkey(suppress=True)
        args = parser().parse_args(["link", "--evm", self.account.address, "--wallet-path", self.directory])
        self.assertIsNone(account_for(args))
        expiry = datetime.now(timezone.utc) + timedelta(seconds=280)
        nonce = str(uuid4())
        message = (f"Confluxia authentication v1\nAudience: {ORIGIN}\nChain ID: 945\nAction: attach_address\n"
                   f"Hotkey: {wallet.hotkey.ss58_address}\nEVM address: {self.account.address.lower()}\n"
                   f"Nonce: {nonce}\nExpires at: {int(expiry.timestamp())}")
        challenge = dict(challenge_id=nonce, expires_at=expiry.isoformat(), message=message)
        signed = self.account.sign_message(encode_defunct(text=message))
        pasted = bytes(signed.signature).hex()  # No 0x prefix is fine.
        with patch("confluxia_cli.api.api", side_effect=[challenge, {}]) as request, \
                patch("builtins.input", return_value=pasted), patch("builtins.print") as output:
            authenticate(wallet.hotkey, None, evm_address=self.account.address)
        path, data = request.call_args.args
        self.assertEqual(path, "miner/addresses")
        self.assertEqual(data["evm_signature"], "0x" + pasted)
        link = next(call.args[0] for call in output.call_args_list if "/sign?m=" in call.args[0])
        encoded = link.split("?m=")[1].strip()
        self.assertEqual(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)).decode(), message)
        # A signature from another wallet is refused before anything is sent.
        other = Account.create().sign_message(encode_defunct(text=message))
        with patch("confluxia_cli.api.api", side_effect=[challenge]), \
                patch("builtins.input", return_value=bytes(other.signature).hex()), patch("builtins.print"), \
                self.assertRaises(Error):
            authenticate(wallet.hotkey, None, evm_address=self.account.address)

    @patch("confluxia_cli.pools.api")
    def test_incomplete(self, api):
        api.return_value = [{"leafIndex": 1, "commitment": "0x" + "11" * 32}]
        with self.assertRaises(Error):
            leaves(POOLS["1"], 1)

    @patch("confluxia_cli.pools.evm.EvmRpc")
    @patch("confluxia_cli.pools.helper")
    def test_transactions(self, helper, factory):
        rpc = factory.return_value
        rpc.chain_id.return_value = 945
        rpc.block_number.return_value = 100
        rpc.estimate_gas.return_value = 123456
        rpc.gas_price.return_value = 10**10
        rpc.get_nonce.return_value = 5
        rpc.send_raw_transaction.return_value = '0x' + '99' * 32
        rpc.wait_for_receipt.return_value = {"status": "0x1", "blockNumber": "0x65"}
        def response(method, params):
            self.assertEqual(method, "eth_call")
            mapping = {"denomination()": 10**18, "levels()": 20, "nextIndex()": 1,
                       "getLastRoot()": 42, "ZERO_VALUE()": 3}
            value = {calldata(k): v for k,v in mapping.items()}.get(params[0]["data"], 0)
            return f"0x{value:064x}"
        rpc.call.side_effect = response
        helper.return_value = {"commitment": "1", "proof": "0x" + "22"*256, "nullifierHash": "2"}
        args = parser().parse_args(["deposit","--pool","1","--out",str(self.note),"--yes"])
        transact(args, self.account)
        self.assertEqual(int(rpc.estimate_gas.call_args.args[0]["value"], 16), 10**18)
        self.assertTrue(self.note.exists())
        args = parser().parse_args(["withdraw","--pool","1","--note",str(self.note),"--yes"])
        with patch("confluxia_cli.pools.leaves", return_value=["0x01"]):
            transact(args, self.account)
        tx = rpc.estimate_gas.call_args.args[0]
        self.assertEqual(tx["value"], "0x0")
        self.assertEqual(tx["data"], calldata("withdraw(bytes,bytes32,bytes32,address,address,uint256,uint256)",
                         b'\x22'*256, (42).to_bytes(32), (2).to_bytes(32), self.account.address, ZERO, 0, 0))
        self.assertEqual(rpc.send_raw_transaction.call_count, 2)
        for call in rpc.send_raw_transaction.call_args_list:
            self.assertEqual(Account.recover_transaction(call.args[0]), self.account.address)
        rpc.chain_id.return_value = 964
        with self.assertRaises(Error):
            transact(args, self.account)
        self.assertEqual(tao(10**17), "0.1")


class TestHotkeyErrors(unittest.TestCase):
    def test_missing_hotkey_names_what_was_tried(self):
        import argparse
        from confluxia_cli.api import Error
        from confluxia_cli.wallets import open_hotkey
        with tempfile.TemporaryDirectory() as directory:
            args = argparse.Namespace(wallet="miner", hotkey="default", wallet_path=directory)
            with self.assertRaises(Error) as caught:
                open_hotkey(args)
        message = str(caught.exception)
        for text in ("'default'", "'miner'", directory, "CONFLUXIA_WALLET", "--hotkey"):
            self.assertIn(text, message)


class TestRetiredPool(unittest.TestCase):
    def test_no_deposits_but_withdrawals(self):
        with patch("sys.stderr"), self.assertRaises(SystemExit):
            parser().parse_args(["deposit", "--pool", "0.1", "--yes"])
        # A note in the retired pool can still be withdrawn.
        self.assertEqual(parser().parse_args(["withdraw", "--pool", "0.1", "--yes"]).pool, "0.1")
