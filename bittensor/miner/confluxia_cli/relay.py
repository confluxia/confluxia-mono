"""Relayer stake commands. The confluxia-relayer package runs the relayer itself."""
import bittensor as bt
from eth_utils import to_checksum_address

from .api import CHAIN, NETUID, ORIGIN, Error
from .pools import calldata, tao


def execute(args, account):
    manager = to_checksum_address(args.manager)
    rpc = bt.evm.EvmRpc(ORIGIN + '/rpc')
    if rpc.chain_id() != CHAIN or int(rpc.call('eth_call', [
            {'to': manager, 'data': calldata('NETUID()')}, 'latest']), 16) != NETUID:
        raise Error('Wrong chain or manager subnet.')

    def send(target, data, limit=None):
        preview = bt.evm.prepare_transaction(rpc, account.address, target, value_wei=0, data=data)
        cost = preview.gas * preview.gas_price_wei
        if preview.chain_id != CHAIN or (limit is not None and cost > limit):
            raise Error(f'Wrong chain, or estimated gas of {tao(cost)} TAO is above --max-gas-tao.')
        print(f'{args.command} to {target} · estimated gas {tao(cost)} TAO')
        if not args.yes and input('Submit? [y/N] ').lower() not in ('y', 'yes'):
            raise Error('Cancelled.')
        result = bt.evm.send_transaction(rpc, account, preview, wait=True)
        print(result['tx_hash'], flush=True)
        if not result["success"]:
            raise Error('Transaction reverted.')

    if args.command == "collateral":
        return collateral(rpc, manager, to_checksum_address(args.evm))
    if args.command == 'stake':
        if not 0 < args.alpha_rao < 2**64 or not 0 < args.min_shares < 2**256:
            raise Error('Check raw alpha and minimum share amounts.')
        print(f'Approve {args.alpha_rao} alpha rao for {manager}')
        send('0x'+'805'.zfill(40), calldata('approve(address,uint256,uint256)', manager, NETUID, args.alpha_rao))
        send(manager, calldata('stake(uint64,uint256)', args.alpha_rao, args.min_shares))
    elif args.command == 'exit' and args.min_alpha_rao is not None:
        if not 0 < args.min_alpha_rao < 2**64:
            raise Error('Check the minimum amount of raw alpha.')
        print('This burns the whole position. If the validator hotkey was only swapped, wait for followDelegateSwap instead.')
        send(manager, calldata('exitWithMinimum(uint256)', args.min_alpha_rao))
    elif args.command == 'redeem':
        print('This burns the whole position, including its claim on any alpha.')
        send(manager, calldata('redeemTao(uint256)', int(args.min_tao * 10**18)))
    else:
        send(manager, calldata('exit()' if args.command == 'exit' else 'requestExit()'))


def collateral(rpc, manager, operator):
    block = rpc.call('eth_getBlockByNumber', ['finalized', False])['number']

    def read(target, method, *args):
        return int(rpc.call('eth_call', [{'to': target, 'data': calldata(method, *args)}, block]), 16)

    prices = '0x'+'808'.zfill(40)
    print(f'SN{NETUID} at finalized block', int(block, 16))
    for method in ('getAlphaPrice', 'getMovingAlphaPrice'):
        value = read(prices, method+'(uint16)', NETUID)
        print(method, tao(value), 'TAO per alpha', '' if value else '· assignments blocked')
    print('Alpha rao', read(manager, 'alpha(address)', operator))
    print('New exit delay in seconds', read(manager, 'exitDelay()'))
    print('Exit timestamp', read(manager, 'unlockAt(address)', operator))
    print('Frozen', bool(read(manager, 'frozen(address)', operator)))
    claimable = read(manager, 'claimableTao(address)', operator)
    print('Redeemable after a dissolution', tao(claimable - claimable % 10**9), 'TAO')
    if read(manager, 'windingDown()'):
        print('Staking is closed for good. Request an exit, then use `confluxia redeem`.')
    print('Gross capacity', tao(read(manager, 'capacity(address)', operator)), 'TAO before reservations')
