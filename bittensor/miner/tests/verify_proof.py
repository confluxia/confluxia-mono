"""Read-only test of the deployed verifier, using a synthetic deposit and tree."""
from bittensor import evm
from confluxia_cli.pools import ORIGIN, calldata, helper
from fixture import ZERO, root_for

secret = b'\x01' * 62
leaf = int(helper(secret)['commitment'])
root = root_for(leaf)
recipient = '0x' + '11' * 20
result = helper(secret, leaves=[str(leaf)], zero=str(ZERO), root=str(root), recipient=recipient)
proof = bytes.fromhex(result['proof'][2:])
assert len(proof) == 256
rpc = evm.EvmRpc(ORIGIN + '/rpc')
assert rpc.chain_id() == 945
inputs = [root, int(result['nullifierHash']), int(recipient, 16), 0, 0, 0]
tx = dict(to='0xD29498356B506CdBDa1f32212B68FD586b186058',
          data=calldata('verifyProof(bytes,uint256[6])', proof, inputs))
assert int(rpc.eth_call(tx), 16) == 1
print('Synthetic proof accepted by testnet verifier')
