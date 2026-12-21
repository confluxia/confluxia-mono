import unittest
from types import SimpleNamespace
from unittest.mock import patch

from confluxia_cli import parser
from confluxia_cli.api import CHAIN, NETUID, Error
from confluxia_cli.relay import execute
from confluxia_cli.pools import calldata


class TestRelay(unittest.TestCase):
    @patch('confluxia_cli.relay.bt.evm')
    def test_position_commands(self, evm):
        manager = '0x' + '1' * 40
        rpc = evm.EvmRpc.return_value
        rpc.chain_id.return_value, rpc.call.return_value = CHAIN, hex(NETUID)
        evm.prepare_transaction.return_value = SimpleNamespace(gas=1, gas_price_wei=1, chain_id=CHAIN)
        evm.send_transaction.return_value = dict(tx_hash='0x', success=True)
        for command, expected in (
            (['request-exit'], calldata('requestExit()')),
            (['exit'], calldata('exit()')),
            (['exit', '--min-alpha-rao', '5'], calldata('exitWithMinimum(uint256)', 5)),
            (['redeem', '--min-tao', '1.5'], calldata('redeemTao(uint256)', 15 * 10**17)),
        ):
            execute(parser().parse_args([*command, '--yes', '--manager', manager]), SimpleNamespace(address=manager))
            self.assertEqual(evm.prepare_transaction.call_args.kwargs['data'], expected)
        with self.assertRaises(Error):
            execute(parser().parse_args(['exit', '--min-alpha-rao', '0', '--yes', '--manager', manager]),
                    SimpleNamespace(address=manager))
