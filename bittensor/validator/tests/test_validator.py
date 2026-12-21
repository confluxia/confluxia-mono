import unittest
from contextlib import redirect_stdout
from io import StringIO
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from confluxia_validator.api import Error
from confluxia_validator.validator import calculate, check, check_inputs, run, step, to_uids

EPOCH = 1000
UIDS = {'owner': 0, 'validator': 1, 'miner': 4}


def answer(**changes):
    """Inputs where 25 of fees are shared and the miner is the only registered one with a score."""
    return dict(chain_id=945, netuid=727, epoch_block=EPOCH, owner_hotkey='owner', miner_emission_epoch_wei='100',
                epoch_blocks=360, fee_percent=150, relay_percent=120, full_stake_wei='100', alpha_price_wei='0',
                registered=['owner', 'miner', 'validator'], links={'0xa': 'miner', '0xb': 'gone'},
                traffic=[dict(tx='0x1', wallet='0xa', gas_wei='10'), dict(tx='0x2', wallet='0xb', gas_wei='5')],
                fees=[dict(tx='0x1', wallet='0xa', fee_wei='10')], relays=[],
                protocol_fees=[dict(tx='0x1', fee_wei='10'), dict(tx='0x3', fee_wei='15')]) | changes


class TestValidator(unittest.TestCase):
    def setUp(self):
        self.wallet = MagicMock()
        self.wallet.hotkey.ss58_address = 'validator'
        self.me = SimpleNamespace(hotkey='validator', uid=1, validator_permit=True, last_update=900)
        neurons = [self.me] + [SimpleNamespace(hotkey=h, uid=u) for h, u in UIDS.items() if h != 'validator']
        subtensor = patch('confluxia_validator.validator.bt.Subtensor').start()
        self.auth = patch('confluxia_validator.validator.fetch_inputs', return_value=answer()).start()
        patch('confluxia_validator.validator.relay_state', return_value=False).start()
        self.addCleanup(patch.stopall)
        self.client = subtensor.return_value.__enter__.return_value
        chain = self.client.at.return_value
        chain.epochs.epoch_status.return_value = dict(last_epoch_block=EPOCH)
        chain.subnets.metagraph.return_value.neurons = neurons
        output = redirect_stdout(StringIO())
        output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)

    def test_weights_are_calculated_from_the_inputs(self):
        scores, weights = calculate(answer(), set(UIDS))
        self.assertEqual(scores['miner']['owed_wei'], 25)
        self.assertEqual(weights, {'miner': 0.25, 'owner': 0.75})
        self.assertEqual(to_uids({'gone': 0.05, 'miner': 0.25, 'owner': 0.7}, 'owner', UIDS), {0: 0.75, 4: 0.25})

    def test_bad_inputs_are_rejected(self):
        for changes in (dict(netuid=1), dict(epoch_block=EPOCH - 360), dict(owner_hotkey='gone'), dict(fee_percent=900)):
            with self.subTest(changes), self.assertRaises(Error):
                check_inputs(answer(**changes), EPOCH)
                calculate(answer(**changes), set(UIDS))

    def test_check_commits_nothing(self):
        check(self.wallet, transactions=True)
        self.auth.assert_called_once_with(self.wallet.hotkey, None)
        self.client.execute.assert_not_called()

    def test_commits_once_per_epoch(self):
        self.assertEqual(step(self.wallet), EPOCH)
        intent, wallet = self.client.execute.call_args.args
        self.assertIs(wallet, self.wallet)
        self.assertEqual((intent.netuid, intent.uids), (727, [0, 4]) if intent.uids[0] == 0 else (727, [4, 0]))
        self.client.execute.return_value.raise_for_failure.assert_called_once_with()
        step(self.wallet, done=EPOCH)
        # After a restart the chain shows that this epoch is done.
        self.me.last_update = EPOCH + 5
        self.assertEqual(step(self.wallet), EPOCH)
        self.client.execute.assert_called_once()

    def test_permit_and_dry_run(self):
        self.me.validator_permit = False
        with self.assertRaises(Error):
            step(self.wallet)
        step(self.wallet, dry_run=True)
        self.client.execute.assert_not_called()

    def test_loop_survives_failures(self):
        self.auth.side_effect = [ConnectionError('down'), answer()]
        with patch('confluxia_validator.validator.time.sleep', side_effect=[None, KeyboardInterrupt]):
            with self.assertRaises(KeyboardInterrupt):
                run(self.wallet)
        self.client.execute.assert_called_once()


if __name__ == '__main__':
    unittest.main()
