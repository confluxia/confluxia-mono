# Miner rewards

How a Confluxia miner is scored and paid. The formula lives in `scoring.py`, which the [backend](https://github.com/confluxia/confluxia-backend/blob/main/confluxia/scoring.py) and the [validator](https://github.com/confluxia/confluxia-validator/blob/main/confluxia_validator/scoring.py) carry as identical copies. The backend collects each epoch's inputs in [rewards.py](https://github.com/confluxia/confluxia-backend/blob/main/confluxia/rewards.py) and [views.py](https://github.com/confluxia/confluxia-backend/blob/main/confluxia/views.py).

## In short

1. Every epoch, each miner gets a **score**: the gas it spent on Confluxia, a bonus on the protocol fees it paid, and a reward for relaying.
2. The epoch's **payout pool** is the protocol fees that all users paid in that epoch, but never more than the subnet's miner emission for the epoch.
3. Miners split the payout pool in proportion to their scores. The subnet owner's hotkey gets the rest of the emission, which Bittensor burns or recycles.

A score is not a payment. It only decides each miner's share of the payout pool. If fees are low, every miner is paid little, however high its score.

## The epoch

An epoch is the subnet's `Tempo`, 360 blocks (about 72 minutes) on SN727. An epoch covers the blocks after the previous epoch block, up to and including its own epoch block. Only finalized, indexed blocks count.

When an epoch ends, the backend collects its inputs once and stores them in `epoch_inputs`. Every validator then calculates from the same inputs.

## The score

Transactions count when they are sent from, or pay to, an EVM wallet that the miner has linked to its hotkey with `confluxia link`. A miner can link several wallets. All of them count for the hotkey.

| Part | What counts | Amount |
|---|---|---|
| Gas reward | Successful transactions that a linked wallet sends straight to a pool, and that emit a `Deposit` or `Withdrawal` | The gas the transaction cost, at 100% |
| Fee reward | Successful withdrawals whose recipient is a linked wallet, whoever sent them | The withdrawal's protocol fee × the fee reward rate |
| Relay reward | Public relay jobs that the miner's operator finalized | Gas of the relay × the relay reward rate × min(1, stake value / full stake) |

`score = gas reward + fee reward + relay reward`, in wei of TAO.

**Settings**

| Setting | Default | Who sets it |
|---|---|---|
| Fee reward rate | 150%, from 100% to 200% | The admin, on the web app's Admin page. `FEE_REWARD_PERCENT` in `apps/backend/.env` is the starting value. |
| Relay reward rate | 120% | `RELAY_REWARD_PERCENT` in `apps/backend/.env` |
| Full stake | 100 TAO | `RELAY_FULL_STAKE_TAO` in `apps/backend/.env` |

**What does not count**

- Relayed withdrawals do not earn the relayer a gas reward. They earn a relay reward instead.
- A relay to one of the miner's own linked wallets earns nothing.
- Jobs of the private relayer earn no relay reward. It is paid the relay fee only.
- An operator paused by the backend earns no relay reward. A frozen operator, or one whose hotkey is no longer registered, counts as having no stake, so its relays earn nothing.
- Calls made through the native Substrate path have no recorded gas, so they add nothing to the gas reward.
- Relay fees that a miner pays to another miner are left out. Otherwise one person with two hotkeys could collect a reward on fees they pay themselves.

**Stake value.** An operator's staked alpha is valued at the epoch's alpha price: the average over the epoch's blocks. If the indexer stored no prices for the epoch, the spot price is used.

## The payout pool and the weights

| Name | What it is |
|---|---|
| Fee pot | Every protocol fee (`ProtocolFeeAccrued`) from successful transactions in the epoch, from all users, miners or not |
| Budget | The miner emission of the epoch: alpha emitted per block × blocks in the epoch × the miners' share of the emission, valued in TAO at the epoch's alpha price |
| Payout pool | min(fee pot, budget) |

Each registered miner with a score above zero is paid:

```
payout = payout pool × miner's score / sum of all scores
weight = payout / budget
```

The subnet owner's hotkey gets `1 − sum of the miners' weights`. If nobody scores, the owner gets all of it. Fees of an epoch are never carried over to the next one.

**Example.** Suppose the budget is 0.15 TAO, users paid 0.01 TAO of protocol fees, and two miners scored 3 and 1. The payout pool is 0.01 TAO. The first miner is paid 0.0075 TAO, a weight of 5%. The second is paid 0.0025 TAO, a weight of 1.67%. The owner's weight is the remaining 93.33%.

The fee reward rate changes how the pool is split between gas and fees. It does not make the pool any bigger.

## From weights to alpha

1. **Calculation.** After an epoch ends, each validator fetches the epoch's inputs from `POST /api/v1/rewards/epoch`, calculates the weights itself and commits them on chain. See the [validator](https://github.com/confluxia/confluxia-validator/blob/main/README.md).
2. **Commit-reveal.** SN727 has commit-reveal on. Weights count only once the chain reveals them, which takes one more epoch.
3. **Payment.** At each epoch, Bittensor combines the weights of all validators, by their stake, and pays the miners' share of the emission in alpha to the miners' hotkeys.

Miners are paid in alpha, not TAO. The weights are calculated in TAO so that gas and fees can be compared with the emission.

### Weights expire

Bittensor ignores the weights of a validator that has not set any for `activity_cutoff` blocks: 5,000 blocks, about 17 hours, on SN727. If no validator has current weights, the chain shares the emission by stake instead. Every hotkey with stake then gets a little alpha each epoch, whatever it did, and no miner is paid for its traffic or relays.

On 22 December 2026 the metagraph was in this state: every incentive was zero, and the staked hotkeys received alpha in proportion to their stake. Keep at least one validator running under a process manager.

## Check an epoch

An authorized validator can recalculate any stored epoch without committing anything:

```sh
confluxia-validator --check
confluxia-validator --check --epoch-block 8687717 --transactions
```

`--transactions` lists every scored transaction hash, so each one can be looked up on chain. The check proves that the formula was applied to the inputs. It cannot prove that the inputs are complete, because the API supplies them.

Miners see their score for the epoch in progress and for the last finished epoch on the Miner tab of the web app's account page. The same report comes from `POST /api/v1/miner/status`. Admins see every epoch's scores, payouts, weights and the alpha received on the Analytics page.

## Limits

- **Validators see linked wallets.** To calculate the scores, validators receive the list of which EVM wallets belong to which hotkey. The API shows this to no one else.
- **Wash traffic.** Gas is refunded at 100%, and fees and relays above 100%. A miner can therefore profit from traffic it makes itself, as long as the payout pool covers it. The payout pool is limited by real fees and by the emission.
- **The API supplies the inputs.** Validators recalculate the weights themselves, but they trust the backend's index for the transactions.
