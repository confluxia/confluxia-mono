"""Validator: once per epoch, calculate the finished epoch's weights from its inputs and commit them on chain."""
import math
import time

import bittensor as bt

from .api import CHAIN, NETUID, NETWORK, Error, fetch_inputs, relay_state
from .scoring import allocate, fee_pot, score

POLL_SECONDS = 60


def log(text):
    print(time.strftime('%Y-%m-%d %H:%M:%S'), text, flush=True)


def tao(wei):
    return f'{int(wei) / 10**18:.6f}'


def check_inputs(data, epoch=None):
    if (data['chain_id'], data['netuid']) != (CHAIN, NETUID):
        raise Error('The API returned inputs for another subnet.')
    if epoch is not None and data['epoch_block'] != epoch:
        raise Error(f"The API has inputs for epoch {data['epoch_block']}, but the chain is at {epoch}.")


def calculate(data, registered):
    """Scores and weights per hotkey, calculated here from the epoch's inputs."""
    if data['owner_hotkey'] not in registered:
        raise Error('The subnet owner hotkey is not registered.')
    if not 100 <= data['fee_percent'] <= 200:
        raise Error('The fee rate is outside 100 to 200 percent.')
    scores = score(data)
    weights = allocate({k: row['owed_wei'] for k, row in scores.items()}, registered,
                       data['owner_hotkey'], int(data['miner_emission_epoch_wei']), fee_pot(data))
    return scores, weights


def report(data, scores, weights):
    """Print each miner's score, its share of the fees and the weight that pays it."""
    log(f"Epoch block {data['epoch_block']}: miner emission {tao(data['miner_emission_epoch_wei'])} TAO "
        f"for {data['epoch_blocks']} blocks, protocol fees {tao(fee_pot(data))} TAO, fee rate {data['fee_percent']}%")
    empty = dict.fromkeys(('gas_reward_wei', 'fee_reward_wei', 'relay_reward_wei', 'owed_wei'), 0)
    # A miner with a score is listed even when there are no fees to pay it.
    listed = {**dict.fromkeys(scores, 0), **weights}
    for hotkey, weight in sorted(listed.items(), key=lambda item: -item[1]):
        row = scores.get(hotkey, empty)
        owner = ' · owner, burned by the chain' if hotkey == data['owner_hotkey'] else ''
        print(f"  {weight:>8.3%}  {hotkey}  gas {tao(row['gas_reward_wei'])} + fee {tao(row['fee_reward_wei'])}"
              f" + relay {tao(row['relay_reward_wei'])} = score {tao(row['owed_wei'])}, "
              f"gets {tao(weight * int(data['miner_emission_epoch_wei']))} TAO{owner}",
              flush=True)


def check(wallet, epoch_block=None, transactions=False):
    """Recalculate an epoch from its inputs. Needs a validator hotkey, but no chain access."""
    data = fetch_inputs(wallet.hotkey, epoch_block)
    check_inputs(data, epoch_block)
    scores, weights = calculate(data, set(data['registered']))
    report(data, scores, weights)
    if transactions:
        links = data['links']
        for tx in data['traffic']:
            print(f"  gas    {tx['tx']}  {tx['wallet']}  {links.get(tx['wallet'])}  {tao(tx['gas_wei'])} TAO")
        for tx in data['fees']:
            print(f"  fee    {tx['tx']}  {tx['wallet']}  {links.get(tx['wallet'])}  {tao(tx['fee_wei'])} TAO")
        for tx in data.get('protocol_fees', []):
            print(f"  total  {tx['tx']}  protocol fee {tao(tx['fee_wei'])} TAO")
        for tx in data['relays']:
            print(f"  relay  {tx['tx']}  {tx['operator']}  {tx['hotkey']}  {tao(tx['gas_wei'])} TAO")


def to_uids(weights, owner, uids):
    """Map hotkeys to UIDs. The owner takes the weight of hotkeys that left."""
    result = {}
    for hotkey, weight in weights.items():
        uid = uids.get(hotkey, uids[owner])
        result[uid] = result.get(uid, 0) + weight
    return result


def step(wallet, dry_run=False, done=None):
    """Commit weights if this epoch has none yet. Return the epoch that is taken care of."""
    hotkey = wallet.hotkey.ss58_address
    with bt.Subtensor(NETWORK) as client:
        chain = client.at(client.finalized_block)
        epoch = chain.epochs.epoch_status(NETUID)['last_epoch_block']
        if epoch == done and not dry_run:
            return epoch
        neurons = chain.subnets.metagraph(NETUID, commitments=False).neurons
        me = next((n for n in neurons if n.hotkey == hotkey), None)
        if not dry_run:
            if me is None:
                raise Error(f'Hotkey {hotkey} is not registered on SN{NETUID}.')
            if not me.validator_permit:
                raise Error(f'UID {me.uid} has no validator permit. It needs more stake.')
            # The chain records the block of a commit, so a restart does not commit twice.
            if me.last_update > epoch:
                log(f'Epoch {epoch}: weights were already committed at block {me.last_update}.')
                return epoch
        data = fetch_inputs(wallet.hotkey)
        check_inputs(data, epoch)
        uids = {n.hotkey: n.uid for n in neurons}
        # The chain's own registrations decide who can be paid, not the API's list.
        scores, by_hotkey = calculate(data, set(uids))
        if relay_state() is False:
            log('Relaying is switched off by the admin. Relay rewards only cover relays finalized earlier.')
        report(data, scores, by_hotkey)
        weights = to_uids(by_hotkey, data['owner_hotkey'], uids)
        if dry_run:
            log('Dry run. Nothing was committed.')
            return epoch
        client.execute(bt.SetWeights(netuid=NETUID, weights=weights), wallet, retries=2).raise_for_failure()
        log(f'Epoch {epoch}: weights committed.')
        return epoch


def run(wallet, dry_run=False, once=False):
    if dry_run or once:
        step(wallet, dry_run)
        return
    log(f'Validator {wallet.hotkey.ss58_address} on SN{NETUID} {NETWORK}')
    done = None
    while True:
        try:
            handled = step(wallet, done=done)
            if handled != done:
                # Each new epoch is picked up within a minute of starting: the API's weights for the epoch that
                # just ended are fetched and committed once. Everything in between is waiting.
                log(f'Epoch {handled} is done. Waiting for the next epoch.')
            done = handled
        except Exception as exc:
            # Weights already on chain stay active. Keep running through API and network outages.
            log(f'{exc if isinstance(exc, Error) else f"{type(exc).__name__}: {exc}"} Retrying in {POLL_SECONDS}s.')
        time.sleep(POLL_SECONDS)
