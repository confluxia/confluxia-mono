import json
import unittest
from datetime import datetime, timezone
from io import BytesIO
from unittest.mock import MagicMock, patch
from uuid import uuid4

from confluxia_validator.api import CHAIN, ORIGIN, Error, fetch_inputs

NOW = 1_800_000_000


def challenge(nonce, hotkey='validator', action='validator_weights'):
    message = '\n'.join(('Confluxia authentication v1', f'Audience: {ORIGIN}', f'Chain ID: {CHAIN}',
                         f'Action: {action}', f'Hotkey: {hotkey}', 'EVM address: -', f'Nonce: {nonce}',
                         f'Expires at: {NOW + 300}'))
    return dict(challenge_id=nonce, message=message,
                expires_at=datetime.fromtimestamp(NOW + 300, timezone.utc).isoformat())


def answer(body):
    return BytesIO(json.dumps(body).encode())


@patch('confluxia_validator.api.time.time', return_value=NOW)
@patch('confluxia_validator.api.urlopen')
class TestApi(unittest.TestCase):
    def setUp(self):
        self.key = MagicMock(ss58_address='validator')
        self.key.sign.return_value = bytes(64)

    def test_inputs_are_signed_for(self, urlopen, _):
        for epoch_block, query in ((None, ''), (1000, '?epoch_block=1000')):
            nonce = str(uuid4())
            urlopen.side_effect = [answer(challenge(nonce)), answer({'epoch_block': 1000})]
            self.assertEqual(fetch_inputs(self.key, epoch_block), {'epoch_block': 1000})
            request = urlopen.call_args.args[0]
            self.assertEqual(request.full_url, ORIGIN + '/api/v1/rewards/epoch' + query)
            self.assertEqual(json.loads(request.data),
                             {'challenge_id': nonce, 'hotkey_signature': '0x' + '00' * 64})

    def test_another_message_is_not_signed(self, urlopen, _):
        urlopen.return_value = answer(challenge(str(uuid4()), action='attach_address'))
        with self.assertRaises(Error):
            fetch_inputs(self.key)
        self.key.sign.assert_not_called()


if __name__ == '__main__':
    unittest.main()
