import os
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from eth_account import Account
from eth_utils import keccak

from confluxia_relayer.__main__ import parser, step
from confluxia_relayer.jobs import WITHDRAW, calldata, submit, validate, verify
from confluxia_relayer.settings import CHAIN, KEY_SETTING, MANAGER, Error, operator_account

POOL = "0xd1b87d78700ad562921ffe11b84c4c24539aebbd"


def assignment(operator):
    fee = 5 * 10**14
    job = dict(id="123", manager=MANAGER.lower(), pool=POOL, recipient="0x" + "33" * 20, nullifier="0x" + "ab" * 32,
               fee=str(fee), deadline=int(time.time()) + 60)
    data = calldata(WITHDRAW, bytes(256), bytes(32), bytes.fromhex("ab" * 32), job["recipient"], operator, fee, 0)
    job["digest"] = keccak(hexstr=data).hex()
    return job, data


class TestRelayer(unittest.TestCase):
    def setUp(self):
        self.account = Account.create()
        self.evm, self.rpc = MagicMock(), MagicMock()
        self.evm.prepare_transaction.return_value = SimpleNamespace(gas=1, gas_price_wei=1, chain_id=CHAIN)
        self.evm.send_transaction.return_value = dict(tx_hash="0xabc", success=True)

    def test_key_from_environment(self):
        # A .env in the working directory, with a real key, must not reach the test.
        empty = tempfile.TemporaryDirectory()
        self.addCleanup(empty.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(empty.name)
        for value in (self.account.key.hex(), "0x" + self.account.key.hex().removeprefix("0x")):
            with patch.dict("os.environ", {KEY_SETTING: value}):
                self.assertEqual(operator_account().address, self.account.address)
        for bad in ("", "secretvalue", "0" * 64):
            with patch.dict("os.environ", {KEY_SETTING: bad}), self.assertRaises(Error) as caught:
                operator_account()
            if bad:
                self.assertNotIn(bad, str(caught.exception))

    def test_only_the_assigned_withdrawal_is_accepted(self):
        job, data = assignment(self.account.address)
        validate(job, MANAGER, self.account.address)
        verify(job, self.account.address, data)
        with self.assertRaises(Error):
            verify({**job, "recipient": self.account.address}, self.account.address, data)
        with self.assertRaises(Error):
            validate({**job, "fee": "0"}, MANAGER, self.account.address)

    @patch("confluxia_relayer.jobs.api")
    def test_submit(self, api):
        job, data = assignment(self.account.address)
        api.return_value = dict(calldata=data)
        self.assertEqual(submit(job, self.evm, self.rpc, self.account, MANAGER, 10**16), "0xabc")
        self.evm.prepare_transaction.return_value.gas_price_wei = 10**17
        with self.assertRaises(Error):
            submit(job, self.evm, self.rpc, self.account, MANAGER, 10**16)
        self.evm.send_transaction.assert_called_once()

    @patch("confluxia_relayer.__main__.open_hotkey")
    @patch("confluxia_relayer.__main__.miner_poll", return_value=None)
    @patch("confluxia_relayer.__main__.private_poll", return_value=None)
    @patch("confluxia_relayer.__main__.api")
    def test_mode_decides_how_to_poll(self, api, private, miner, open_hotkey):
        args = parser().parse_args([])
        api.return_value = dict(open=True, mode="private", private_relayer=self.account.address.lower())
        step(args, self.rpc, self.account, [])
        private.assert_called_once_with(self.account)
        open_hotkey.assert_not_called()
        api.return_value = dict(open=True, mode="private", private_relayer="0x" + "00" * 20)
        step(args, self.rpc, self.account, [])
        api.return_value = dict(open=False, mode="public", private_relayer=None)
        step(args, self.rpc, self.account, [])
        private.assert_called_once()
        miner.assert_not_called()
        api.return_value = dict(open=True, mode="public", private_relayer=None)
        step(args, self.rpc, self.account, [])
        miner.assert_called_once_with(open_hotkey.return_value, self.account)


if __name__ == "__main__":
    unittest.main()
