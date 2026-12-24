# Operating the SN727 testnet relay

This is an experimental implementation for Bittensor EVM 945. The default stack leaves relay requests disabled. Direct withdrawals and the public volume leaderboard work either way. A relay pays the relayer 5 basis points of the pool denomination, on top of the protocol fee paid to the relayer manager. The two-minute quote covers proving, acceptance and inclusion. It does not expire a proof on-chain.

## Activation checklist

1. Confirm transfers remain enabled on SN727. Choose a shared SN727 delegation hotkey, a review multisig address and a dedicated freezer EVM address. Check the delegation hotkey is registered and accepts stake. Use a separate miner operator EVM account. Do not publish the operator to miner hotkey binding. Alpha is already staked against this delegation target by the operator's EVM mirror before it is transferred. Deposits pool alpha and share gains and losses proportionally.
2. Run `yarn test` in contracts. The [staking tests](https://github.com/confluxia/confluxia-contracts/blob/main/test/ConfluxiaRelayerStaking.ts) simulate the Bittensor precompiles. Run the Python tests with a PostgreSQL test database. Never put signing keys in the repository.
3. Deploy the [combined stack](https://github.com/confluxia/confluxia-contracts/blob/main/ignition/modules/ConfluxiaStack.ts) on bittensorTestnet using the [contracts instructions](https://github.com/confluxia/confluxia-contracts/blob/main/README.md). Verify the manager, chain, treasury, NETUID, delegate and role memberships. Grant the review multisig DEFAULT_ADMIN_ROLE before revoking deployer access. Keep FREEZER_ROLE separate. The manager must match each new pool's immutable feeManager. Old pools keep their original manager. Prepare a new index and update the app deployment configuration before switching traffic. Keep access to earlier pools for outstanding notes.
4. Before enabling assignments, use a small test position to check approval, the received share amount, alpha units, configured full exit delay (initially seven days) and the amount received back. Account for rounding and any transfer fees. Check the exit during a test freeze and after multisig resolution. The CLI approves only the requested amount. Revoke any residual approval on the staking precompile if staking fails. Do not fund the contract until custody and exit behavior have been independently reviewed.
5. Configure RELAY_MANAGER in apps/backend/.env with the verified contract address, and VALIDATOR_HOTKEYS with the authorized SS58 addresses as a JSON list. Use the existing local RPC_URL and DATABASE_URL. Rebuild api, indexer and nginx together. GET /api/v1/relay reports configuration. GET /api/v1/relay/totals reports finalized relay totals over 24 hours. An enabled API can still have no eligible miners. All of spot price, moving price and the executable quote must be positive.
6. Keep the optional relay-freezer Compose profile off until an appeal and recovery process is defined. The service alone mounts /etc/colfluxia/relay-freezer as a secret containing a dedicated hex testnet key readable by container UID 10001. Never use an admin, validator or treasury key. Enable with docker compose --profile relay-freezer up -d relay-freezer after verifying configuration. Monitor freeze_tx and freeze_finalized separately. A broadcast failure or dropped transaction with a stored hash requires operator review before retrying.

## Commands

The CLI defaults to the current testnet manager. Pass `--manager` to use another one. Use your existing Bittensor keystore. Read-only collateral queries need no private key. Choose minimum shares from a reviewed stake preview. A deposit mints `received * (totalShares + 1e9) / (balance + 1)` share units, which is one billion per alpha rao in an empty pool.

```sh
confluxia collateral --evm "$OPERATOR"
confluxia link --wallet miner --hotkey default --evm "$OPERATOR"
confluxia stake --wallet miner --evm-key default --alpha-rao "$AMOUNT" --min-shares "$MIN_SHARES"
confluxia enable-relayer --wallet miner --hotkey default
confluxia-relayer --wallet miner --hotkey default   # CONFLUXIA_EVM_PRIVATE_KEY in .env; wallet and hotkey only in public mode
confluxia request-exit
confluxia exit
confluxia redeem --min-tao "$MIN_TAO"   # only after the subnet was dissolved
confluxia-validator --wallet validator --hotkey default --dry-run
```

Relaying is off for every miner until it runs `confluxia enable-relayer`. `confluxia disable-relayer` stops new assignments. Stop the relayer before requesting an exit. The admin chooses private mode (only the configured [relayer](https://github.com/confluxia/confluxia-relayer/blob/main/README.md) gets jobs, the default) or public mode (miners' relayers, picked by stake). The [validator](https://github.com/confluxia/confluxia-validator/blob/main/README.md) is a separate package. It commits weights once per epoch until it is stopped. With --dry-run it only shows them. It requires a validator permit, fetches each finished epoch's inputs from the authorized API, calculates the weights itself and maps hotkeys against the finalized metagraph. Miners share the epoch's protocol fees in proportion to their scores, up to the miner emission. The rest goes to the subnet owner's UID, where Bittensor burns or recycles it. See [rewards](rewards.md). Relays to the operator's own linked wallets earn nothing. Other forms of wash activity remain possible. Review a dry run before starting the validator.

## Evidence and recovery

The backend supplies calldata once to the operator signing the assignment, then matches indexed finalized events, sender, pool and calldata. A different sender, late inclusion or different proof receives no credit. Native EVM calls use the indexed EVM source. A conflicting recipient from the assigned operator with the same nullifier pauses assignments. On-chain freezing additionally requires signatures from the operator for two recipients on the same assignment, supplied to the acceptance endpoint, and an independently re-read finalized EVM receipt for the conflicting recipient. A native call without an Ethereum receipt requires manual review. A valid proof cannot change its recipient. The freezer key itself is trusted by the contract, so isolate and monitor it. A reviewer can call resolve with the exact evidence hash. Review the database pause separately before resuming the miner.

The queue clears calldata at settlement or expiration. The chain index still stores public finalized calls. Collected proof inputs include the recipient and relayer. Never send a note, secret or private key to the API. A user who loses the browser session should check finalized activity before retrying. An expired proof can still be broadcast.
