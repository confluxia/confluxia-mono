# Confluxia relayer miners

Design notes for relaying on Bittensor EVM testnet 945, netuid 727. See the [operating guide](relay-testnet.md) for activation and recovery, and the [relayer](https://github.com/confluxia/confluxia-relayer/blob/main/README.md) for running one.

## Invariants

- The user chooses the recipient locally. The browser or CLI creates the proof. Only the proof and public inputs leave the device. The backend never asks for the note, secret, nullifier preimage or a signing key.
- A pool verifies root, nullifier hash, recipient, relayer, fee and refund. It pays the proof's relayer address, whoever sends the transaction. A different sender can broadcast the same proof. A successful transaction with different inputs does not by itself prove miner misconduct.
- The link between a hotkey and its EVM wallets stays private in the backend. Relaying uses separate operator keys. Native stake positions reveal the delegation hotkey publicly. If a relayer's own hotkey were the delegation target, stake transfers could reveal the association, so all operators delegate to one shared hotkey.
- Collateral gates job assignment through Confluxia. It cannot stop anyone from calling a pool directly.

## ConfluxiaRelayerManager

One manager per network, behind an upgrade proxy, with a collateral netuid fixed at deployment. It uses the staking precompile at `0x805` and the alpha views at `0x808`. It credits the alpha it actually received, in native base units, never the requested amount alone, and records emissions only through deposits, exits and `syncCustody()`. See the [contracts](https://github.com/confluxia/confluxia-contracts/blob/main/README.md#confluxiarelayermanager) for its rules.

Each operator position tracks its shares, pending exit, unlock time and freeze status. An exit request removes the whole position from usable capacity at once. The exit delay starts at seven days, longer than any job plus the dispute window. A position cannot leave while frozen, and a repeated request cannot shorten the delay.

A separate freezer key can freeze a position with unique evidence. It cannot withdraw, confiscate, unfreeze or administer roles, and the same account cannot be an admin. Events carry evidence hashes and case IDs, never proofs or wallet links. Only an admin can resolve a case. A backend pause is separate from an on-chain freeze.

## Assignment and settlement

1. A registered miner authenticates with its hotkey and proves control of its operator key with one challenge that both sign. The backend checks registration, key binding, stake, exit and freeze status at finalized blocks.
2. In public mode the backend picks an online relayer at random, weighted by staked alpha. In private mode it picks the one address that the admin set, without collateral. The relayer polls for the job. The backend reserves the pool denomination against that operator under a database row lock and returns a two-minute quote with the chain, pool, fee, recipient, relayer payout address, deadline and job ID. Quotes are rate-limited, and abandoned ones expire.
3. The client checks the quote, generates a proof bound to exactly those inputs and submits it. The backend simulates the withdrawal against the pool, rejects a second active job for the same pool and nullifier, and keeps proofs out of logs. Only the assigned operator gets the calldata, after it signs the assignment digest, which includes the proof hash.
4. The relayer broadcasts and pays the gas. The backend treats the submitted hash as a hint only. It credits the job when it indexes a finalized withdrawal event from the expected pool with the same public inputs, sent by the assigned operator. Duplicate broadcasts and unrelated transactions earn nothing.
5. On timeout the backend checks the chain again before releasing capacity, because a proof stays valid after the off-chain deadline. The recipient, payout address and fee never change. A new quote with different inputs needs a new proof.
6. On conflicting evidence the backend quarantines the job, pauses new assignments for the operator and re-reads the chain. User reports, failed transactions, mismatched hashes, competing submissions or indexer lag alone never cause a freeze. An automatic freeze needs two conflicting recipients signed by the operator for the same assignment, plus an independently re-read finalized receipt.

## Capacity

Capacity uses integers and values only the operator's usable SN727 alpha. It is the lowest of three values in TAO: at the spot price, at the moving price, and at the executable sale quote. It is zero if any of them is missing or zero, and the price of another subnet is never used. Reserved pool denominations are subtracted, and a job needs enough left. Capacity is checked at assignment and again at acceptance. A price drop blocks new work, but does not penalize jobs already assigned.

One TAO of usable collateral covers one 1 TAO relay, or up to ten concurrent 0.1 TAO relays. It never covers a 10 TAO relay. A reservation for 0.1 TAO leaves 0.9 TAO of capacity.

## Pay and rewards

A relayer earns in two ways:

- **Relay fee:** 5 basis points of the pool denomination, which the pool pays out of the withdrawal to the relayer address in the proof. The private relayer earns only this.
- **Subnet reward:** public relays count toward the miner's score: 120% of their gas, scaled by min(1, stake value / 100 TAO). See [rewards](rewards.md).

The backend keeps finalized jobs in their own ledger, apart from trading volume, keyed by chain, pool, nullifier and job ID. It records the protocol fee from `ProtocolFeeAccrued` apart from the relay fee, the denomination and the gas. Funds move on chain. The backend only counts.

Validators fetch each finished epoch's inputs from the backend and calculate the weights themselves. Weights decide how the subnet's emission is paid. They do not move the collected fees, which go to the treasury.

## Settled design

- Miners stake alpha they already hold on SN727, delegated to one shared hotkey. Stake emissions stay in the manager and raise the value of every share.
- The exit delay starts at seven days. A quote lasts two minutes. The freezer is a separate key.
- Relayers get both the relay fee and subnet rewards.
- Testnet SN727 is a development target. The mainnet subnet and validator authority are still to be decided.

References: [Alpha precompile](https://www.bittensor.com/docs/guides/evm/precompiles/alpha), [chain state](https://www.bittensor.com/docs/guides/evm/read-chain-state), [validator weights](https://preview.bittensor.com/docs/tx/set-weights), [verifier inputs](https://github.com/confluxia/confluxia-contracts/blob/main/contracts/confluxia/Confluxia.sol), [fee payout](https://github.com/confluxia/confluxia-contracts/blob/main/contracts/confluxia/TAOConfluxia.sol).
