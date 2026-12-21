# Confluxia relayer miners

Implementation notes for Bittensor EVM testnet 945, netuid 727. See the [activation checklist and known limitations](relay-testnet.md) for what is implemented and how to verify it.

## Invariants

- The user chooses the recipient locally. The browser or CLI creates the proof. Only the proof and public inputs leave the device. Never request the note, secret, nullifier preimage or signing key.
- The V3 pool verifies root, nullifier hash, recipient, relayer, fee and refund. It pays the proof's relayer address, regardless of transaction sender. A different sender can broadcast the same proof. A successful transaction with different inputs does not by itself establish miner misconduct.
- A public staking contract must not publish the private hotkey to linked EVM wallet table. Keep the existing dual-signature binding private and use separate operator keys for relaying. Native stake positions reveal a delegation hotkey publicly. If the relayer's own hotkey is the delegation target, stake transfers may reveal the association. Decide on a custody design before enabling deposits.
- Collateral gates job assignment through Confluxia. It cannot stop someone from calling a public V3 pool directly.

## ConfluxiaRelayerManager

Deploy separately for each network and immutable collateral netuid. Use the staking V2 precompile at 0x805 and alpha views at 0x808. Validate approval, transferStakeFrom, contract custody and return to the original operator on testnet with a round-trip test before accepting deposits. Credit actual received alpha in native base units, never the requested amount alone. Account explicitly for emissions and rounding. An external wallet balance check cannot enforce withdrawal locks.

Each operator position tracks deposited alpha, pending exit alpha, unlock time and freeze status. An exit request immediately removes that amount from usable capacity. Reject exits that would undercollateralize assigned work. Enforce outstanding reservations on-chain or implement a full exit cooldown longer than the maximum job lifetime plus finality and dispute windows, and stop new assignments at exit request. Never allow release while frozen. A cancellation or re-request must not shorten the cooldown.

Use a separate limited freezer key with no withdrawal, confiscation, unfreeze or role-administration permissions. Emit evidence hashes and case IDs, never proofs or wallet mappings. Require independent multisig review to resolve cases. Make freeze submission idempotent and audit all transitions. Distinguish a backend pause from a finalized on-chain freeze. Define a review deadline, appeal and recovery policy before funding.

## Assignment and settlement

1. A registered miner authenticates with its subnet hotkey and proves control of an operator key via a domain-separated challenge. Check registration, key binding, stake, exit and freeze status at finalized blocks. Verify the subnet permits the required stake transfers.
2. In public mode the backend picks an online relayer at random, weighted by staked alpha. In private mode it picks the one address that the admin set, without collateral. The [relayer](../apps/relayer/README.md) fetches the job. Atomically reserve a pool denomination under a database row lock for that operator. Return a short-lived assignment with chain, pool, fee, recipient, relayer payout address, deadline and job ID. Rate-limit reservations and expire abandoned ones.
3. The client verifies the quote, generates a proof bound to those exact inputs and submits it to the backend. Verify against the configured pool/verifier and check the root and unspent nullifier. Reject duplicate active jobs per chain, pool and nullifier. Require the operator's signed acceptance of the canonical assignment digest including the proof hash. Keep proofs out of logs. Limit delivery to the assigned miner.
4. The miner broadcasts and pays gas. Track submitted hashes as hints. Independently index finalized withdrawal events from the expected contract. Compare public inputs and validate the sender separately from the paid relayer. For native EVM calls check the authenticated EVM source. Do not credit duplicate broadcasts or successful transactions unrelated to the assignment.
5. On timeout, recheck chain state before releasing capacity. A proof can remain valid after an off-chain job deadline. Never silently change the recipient, payout key or fee. A new quote with different public inputs requires a new proof.
6. On conflicting evidence quarantine the job, pause new assignments and re-read canonical data. Never freeze on user reports, failed transactions, mismatched hashes, competing submissions or indexer lag alone. For an enforceable automatic freeze, define a specific verifiable violation such as two conflicting operator signatures for the same assignment nonce, with the original user-authorized intent. Require independent confirmation. If the off-chain assignment must be enforceable on-chain, add a manager entry point verifying the signed assignment and forwarding to V3. It cannot prohibit direct V3 calls.

## Capacity

Use integer units. Value only freely available SN727 alpha. Proposed conservative gross capacity is the minimum of spot value, moving-price value and executable sale quote after slippage, all converted to the same TAO unit. Fail closed on missing, stale or invalid quotes. Subtract active reserved pool denominations and reject negative remaining capacity. Revalue before assignment and again before acceptance. A price drop blocks additional work without penalizing existing jobs automatically.

At finalized testnet block 8667828, SN727 had one UID. Spot was 522963000000000 and the executable quote for 1 alpha was 522427 rao. The moving price was zero. Capacity stays zero until all three inputs are positive. Never substitute the price of another subnet.

One TAO of usable collateral supports a single 1 TAO relay or up to ten concurrent 0.1 TAO relays. It never authorizes a 10 TAO relay. A reservation for 0.1 leaves 0.9 TAO of capacity.

## Accounting and weights

Track finalized jobs in a separate ledger from personal trading volume. Uniqueness keys include chain, pool, nullifier and job ID. Record protocol fees from ProtocolFeeAccrued separately from the Withdrawal event's relayer fee, pool denomination and actual gas cost when observable. Avoid attributing an intermediary's gas to a different operator. V3 distributes funds on-chain. A backend counter does not collect funds.

Scoring uses one epoch (Tempo blocks) at a time. Miners share all protocol fees collected in the epoch in proportion to their scores; the amounts below are scores, not payments. Traffic makers are owed the gas of their deposits and withdrawals in full, plus the protocol fee of their withdrawals times a rate that the admin sets from 100% to 200% (150% by default). Bigger pools pay bigger fees, so they earn more. Relayers are owed 120% of the gas of finalized relays, scaled by min(1, stake / 100 TAO). Unresolved and duplicate jobs are excluded. See [Rewards](../apps/backend/README.md#rewards). Payments above cost leave an incentive for wash traffic, limited only by the subnet's emission.

The backend calculates weights once per epoch. A validator process fetches them, maps hotkeys to current UIDs on the configured reward subnet, and commits them through the SDK. It stops for that epoch on a network or epoch mismatch, stale state, invalid weights or a missing permit. Keep the validator signer separate from the public API and freezer. Weights influence emissions and do not transfer the collected fees.

## Decisions before deployment

- Confirm whether miners supply existing SN727 alpha or deposit TAO for conversion, the delegation target, and who receives stake emissions.
- Choose cooldown duration, assignment windows, dispute deadline, role addresses and freeze evidence policy.
- Choose direct relayer fees, emissions only, or both. Confirm the fee cap, scoring period and handling of zero-fee jobs.
- Confirm the reward subnet and validator authority. Testnet SN727 is a development target only.

References: [Alpha precompile](https://www.bittensor.com/docs/guides/evm/precompiles/alpha), [chain state](https://www.bittensor.com/docs/guides/evm/read-chain-state), [validator weights](https://preview.bittensor.com/docs/tx/set-weights), [V3 verifier inputs](../contracts/contracts/confluxia/Confluxia.sol), [fee payout](../contracts/contracts/confluxia/TAOConfluxia.sol).
