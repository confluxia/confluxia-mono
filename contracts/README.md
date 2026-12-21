# Confluxia contracts

The build pins Solidity `0.8.24`. Local builds and tests target Cancun. The production profile, which the stack deployment and upgrades use, targets Shanghai, as in earlier Bittensor deployments. OpenZeppelin Contracts 5.4.0 supplies role management, reentrancy protection and the upgrade proxy.

Use Node.js 22.13+, 24, or 26. This is a workspace of the repository root, which holds the lockfile and Yarn 4.19.0, and `.yarnrc.yml` directs an existing Yarn launcher to that release. If your shell has no `yarn` command, you can run the same commands with `node .yarn/releases/yarn-4.19.0.cjs` in place of `yarn`.

Run these in `contracts/`:

```sh
yarn install --immutable
yarn build
yarn typecheck
yarn test
```

`yarn test` runs the TypeScript suite on an in-memory Hardhat network. It covers Merkle tree capacity and root expiry, native pool payments and rollback, and Groth16 verification against a Confluxia v1 proof, a legacy proof, and malformed inputs. Pool tests use a mock hasher and verifier. Verifier tests use the deployed Groth16 contract. Run `yarn coverage` to generate the Solidity coverage report.

## Deploy the verifier

Run `yarn deploy:simulate` to deploy the Confluxia v1 Groth16 verifier to an in-memory Hardhat network. To generate proofs for this verifier, use the v1 proving key and a 20-level tree. The [ceremony record](ceremony/v1/README.md) documents the artifacts and how to verify the key. The `TAOConfluxia` constructor takes the verifier address, a compatible MiMC hasher address, its denomination in EVM wei (1 TAO = 10¹⁸ wei), the required tree height of `20`, and the shared `ConfluxiaRelayerManager` address. Other heights revert during deployment.

New pools use `uint256(keccak256("confluxia")) % FIELD_SIZE` as their empty-leaf value. Off-chain proof builders should read `ZERO_VALUE()` from the target pool and derive the higher empty nodes with the same MiMC hash used by the contract.

## ConfluxiaRelayerManager

Deploy one `ConfluxiaRelayerManager` per network behind a proxy, which calls `initialize(admin, treasury, netuid, delegate, freezer)` once. The stack deployment does this. Always use the proxy address. Pass it as the last constructor argument to each `TAOConfluxia` denomination pool. Each denomination pool holds its own deposits and Merkle history. The connected pools share the fee rate and treasury.

Wallet-to-miner selections belong in access-controlled application storage off-chain. Use aggregate statistics when miners need reporting without users' wallet addresses. Links published by earlier deployments remain visible in chain history.

The fee starts at zero. An admin can schedule one withdrawal fee change at a time using `scheduleWithdrawalFeeUpdate`, with a rate from `0` through `10` basis points (0% through 0.1%). Anyone can read the scheduled rate and earliest execution time through `pendingWithdrawalFeeUpdate()` or the `WithdrawalFeeUpdateScheduled` event. The active rate changes when anyone calls `executeWithdrawalFeeUpdate()` at least 24 hours after scheduling. The change expires seven days after it becomes executable and must then be cancelled. An admin can cancel a scheduled change, and a replacement starts a fresh 24-hour notice period.

OpenZeppelin `AccessControlEnumerable` provides `DEFAULT_ADMIN_ROLE` and `FREEZER_ROLE`. Admins control fee scheduling, treasury changes, delegate updates, exit delays, dispute resolution and role membership. Freezers can freeze existing positions with unique evidence. A single account cannot hold both roles. Grant a replacement admin before revoking or renouncing the last admin. A zero initial freezer leaves that role unassigned.

Miners stake existing alpha of the configured subnet, delegated to the configured hotkey. `NETUID()` returns the subnet, which is fixed at deployment because shares are claims on its alpha. With a zero netuid and delegate the manager only handles fees and `stake` reverts with `StakingDisabled`. Shares track actual custody changes. A deposit mints `received * (totalShares + 1e9) / (balance + 1)` shares and an exit uses the same price. The extra 1e9 virtual shares belong to nobody and stop the first stakers from manipulating the price. A full exit request immediately removes capacity. The initial exit delay is seven days. Admins can call `setExitDelay(uint64)` with 3,600 through 31,536,000 seconds. Decreases apply immediately. Increases apply after one day, and `pendingExitDelay()` shows them. Each request stores its unlock timestamp, which later changes do not move. After a decrease, an operator can call `requestExit()` again to unlock sooner. A frozen position cannot exit until an admin resolves the case. After 30 days anyone can call `releaseExpiredFreeze(operator)`. If a position is frozen again within 30 days of a `resolve`, its earlier frozen time counts towards this limit. This starts the position's exit if it was not already running, and blocks new freezes until one day after the exit can be completed, or until the exit. A delay increase that took effect during the freeze does not apply to that exit. The operator can stake again after exiting. Only `resolve` returns a frozen position to service. For one day after it, the operator can still request an exit with the delay from before the freeze.

**Trust in the subnet owner.** Bittensor lets a subnet's owner switch off stake transfers at once (`sudo_set_toggle_transfer`). While they are off, `stake` and both alpha exits revert. If the same party owns the subnet and administers the manager, operators rely on it to keep transfers on: the upgrade delay only lets them leave if they can also transfer their stake. Keep the subnet owner key as safe as the admin key, and never switch transfers off while positions are open. The manager has no other way to pay out alpha, so a permanent change by root would need an upgrade that unstakes to TAO.

Deposits and exits tolerate settlement differences of up to 2 rao. The manager records the alpha it expects to hold. If the balance falls below that, `stake` and `exit` revert with `CustodyLost`:

- **The delegate's owner swapped the hotkey.** Anyone can call `followDelegateSwap(newHotkey)` at once. It only succeeds if the expected alpha has left the current delegate and is already held under the new hotkey. If Bittensor has a successor on record for the old hotkey, the new one must be in that line of successors. The old hotkey's owner can overwrite or break this record by registering a hotkey again. An admin can then still follow the swap at once, with the same check of the alpha. Following a swap does not move stake. A scheduled delegate update to another hotkey stays in force, so a validator cannot prevent its replacement by swapping. If it swaps right before the update, follow the swap and execute the update directly afterwards. Emissions are only part of the expected alpha once a deposit, an exit or `syncCustody()` has recorded them. Anyone can call `syncCustody()`, so schedule it regularly. Read the new hotkey from `getHotkeySuccessor(bytes32,uint16)` on the staking precompile `0x805`, or from the chain's `HotkeySwappedOnSubnet` event if the owner registered the old hotkey again. Bittensor then blocks another swap of that stake for 7,200 blocks, about one day, which leaves time to exit. While no shares exist, an admin instead calls `scheduleDelegateUpdate(newHotkey)`, and anyone can call `executeDelegateUpdate()` after one day and for seven days. The same schedule changes the validator while shares exist. Executing it then moves all stake to the new hotkey, so operators get one day of notice, which is shorter than the initial exit delay.
- **The subnet was dissolved and its alpha became TAO.** Bittensor reuses netuids, so the manager remembers the subnet's registration block. Once another subnet uses the netuid, staking, capacity and `exit` stop by themselves, `redeemTao` is open, and anyone can call `startWindDown()`. Before that, an admin should call it after a dissolution. It permanently closes staking. TAO is credited to the shares that exist when it arrives, so later deposits have no claim on it. Operators whose exit delay has passed call `redeemTao(minAmount)` to exchange their position for the amount that `claimableTao(operator)` quotes, rounded down to whole rao.
- **Alpha was genuinely lost.** Operators can accept a smaller payout with `exitWithMinimum(minAlpha)`. Staking stays closed until the affected positions have exited.

Call `redeemTao` and `exitWithMinimum` only after confirming the cause. Always set a minimum for both, and for `stake`. Both burn the whole position, so doing this during a hotkey swap gives it up. Follow the swap first. An admin can send untracked TAO to the treasury with `sweepSurplus()` only while no shares exist.

`protocolFee(denomination)` quotes the fee in wei at the current rate. The quote rounds down to whole rao (1 rao = 10⁹ EVM wei), and the shared contract only accepts fee contributions in whole rao. Each successful withdrawal pays the denomination minus the relayer and protocol fees to the recipient and forwards the protocol fee to the shared contract. Anyone can call `claimProtocolFees()` to send all accrued fees to the treasury configured at the start of the claim, including fees accrued before a treasury change.

Pools do not trust the manager with their deposits, because it can be upgraded. Each pool limits the protocol fee to 100 basis points (1%) itself and charges that maximum if the manager quotes more. The current manager allows at most 10 basis points, so only an upgraded manager can reach the pool limit. If the manager fails to quote or accept a fee, the withdrawal goes through and the recipient receives that amount.

### Upgrade the manager

Edit `ConfluxiaRelayerManager.sol`, run `yarn test`, then:

```sh
yarn upgrade:bittensor:testnet
yarn upgrade:bittensor:testnet status
yarn upgrade:bittensor:testnet cancel
```

The first command builds the contract, checks its storage layout against the running version, deploys the new implementation and schedules the upgrade. Once the delay has passed it executes it. Run it again to continue. With the testnet default of no delay, one run does everything. The proxy address, positions, fees and roles stay the same, and pools need no change. Use `upgrade:bittensor:mainnet` for mainnet. Any funded key can deploy the implementation. If the signer is not the admin, the command prints the timelock transaction to submit from the multisig, once to schedule and again to execute.

- **Adding state.** Declare new state variables after the last existing one. Never remove, rename, reorder or retype existing ones. The command refuses such changes. Keep the parent contracts and the OpenZeppelin version too, because their storage is not part of this check.
- **Setting state.** Constructors and initial values such as `uint256 public x = 5` have no effect behind the proxy. Define `function migrate() external reinitializer(2)` instead, and the upgrade calls it in the same transaction. Increase the number for each later migration, and remove `migrate()` from versions that do not need one.
- **Records.** `ignition/implementations/chain-<id>.json` holds the layout of each deployed implementation. Commit it. The command needs the entry of the running version.
- **Control.** A `TimelockController` owns the proxy's `ProxyAdmin`. The initial admin can schedule, cancel and execute upgrades. An upgrade can change every rule of the manager, including access to staked alpha and accrued fees. These timelock roles are separate from the manager's. When you replace the manager's admin, also grant and revoke the timelock's `PROPOSER_ROLE`, `CANCELLER_ROLE` and `EXECUTOR_ROLE` through a scheduled timelock operation.
- **Delay.** `CONFLUXIA_TESTNET_UPGRADE_DELAY` defaults to 0 seconds. `CONFLUXIA_MAINNET_UPGRADE_DELAY` defaults to 691200, eight days, so that operators can leave with the initial seven-day exit delay first. Both apply at deployment.

Managers deployed before the proxy cannot be upgraded. Rerunning the stack deployment after an upgrade is not supported, because Ignition compares the original bytecode. After an upgrade, run the backend's `scripts/deployments.py` so that it decodes new functions and events.

### Update the withdrawal fee

To schedule or cancel, set the corresponding `BITTENSOR_TESTNET_PRIVATE_KEY` or `BITTENSOR_MAINNET_PRIVATE_KEY` in the contracts project's `.env` to the manager admin's key. Pass the proposed fee as an integer from `0` to `10` basis points. For example, `5` is `0.05%` and `0` disables the fee once executed.

```sh
yarn fees:bittensor:testnet 5
yarn fees:bittensor:testnet status
yarn fees:bittensor:testnet execute
yarn fees:bittensor:testnet cancel
```

Use `fees:bittensor:mainnet` for mainnet. The `status` command is read-only and can run without a private key. The `execute` command uses any funded signer after the deadline. The script reads the fee manager address from that chain's Ignition deployment. Set `CONFLUXIA_TESTNET_FEE_MANAGER_ADDRESS` or `CONFLUXIA_MAINNET_FEE_MANAGER_ADDRESS` in `.env` to target a specific fee manager. The executed rate applies to all denomination pools connected to it.

## Deploy to Bittensor EVM

| Hardhat network | Chain ID | RPC URL |
| --- | ---: | --- |
| `bittensorMainnet` | 964 | `https://lite.chain.opentensor.ai` |
| `bittensorTestnet` | 945 | `https://test.chain.opentensor.ai` |

Copy `.env.example` to `contracts/.env` if needed. Use `NAME=value` syntax. Keep private keys out of version control. The stack deploys five pools (0.1, 1, 10, 100 and 1000 TAO) sharing one manager, verifier and MiMC hasher. The admin setting receives the initial admin role. The deployer keeps no role unless it is the admin.

| Full stack setting | Purpose |
| --- | --- |
| `BITTENSOR_TESTNET_PRIVATE_KEY` | Funded deployer’s EVM signing key |
| `CONFLUXIA_TESTNET_ADMIN` | Optional admin address. Defaults to the deployer. |
| `CONFLUXIA_TESTNET_TREASURY` | EVM address receiving protocol fees |
| `CONFLUXIA_TESTNET_NETUID` | Subnet whose alpha is staked, currently `727` on testnet |
| `CONFLUXIA_TESTNET_DELEGATE` | Public hotkey of the shared delegation target on that subnet, encoded as `0x` followed by 64 hex digits |
| `CONFLUXIA_TESTNET_FREEZER` | Optional separate EVM address granted the freezer role. Leave blank to grant it later. |

Choose a hotkey registered on that subnet that accepts delegation. Operators must already have alpha staked against this same hotkey to transfer it to the manager. The manager uses the key for stake balances, deposits and returns. Never enter a seed or private key here. A wallet name, SS58 string, EVM address or subnet number will not work. Confirm the target before deployment. Later updates only follow stake that has already moved to a new hotkey.

For mainnet the full stack requires `BITTENSOR_MAINNET_PRIVATE_KEY`, `CONFLUXIA_MAINNET_TREASURY` and `CONFLUXIA_MAINNET_ADMIN`. The admin must be a deployed multisig contract, and the script asks for confirmation in the terminal. Store the key with `yarn hardhat keystore set BITTENSOR_MAINNET_PRIVATE_KEY` instead of `.env`. Set `CONFLUXIA_MAINNET_NETUID` and `CONFLUXIA_MAINNET_DELEGATE` to the mainnet subnet and hotkey to enable staking, with an optional `CONFLUXIA_MAINNET_FREEZER`. If both are blank the manager only handles fees. The subnet is set when the proxy is deployed. Enabling staking later needs an upgrade with a migration that sets it. RPC overrides are optional on both networks. Verifier-only deployments do not need any `CONFLUXIA_*` settings.

### Testnet

```sh
yarn deploy:bittensor:testnet:stack
```

### Mainnet

```sh
yarn deploy:bittensor:mainnet:stack
```

Ignition records addresses in `ignition/deployments/chain-945/` for testnet and `ignition/deployments/chain-964/` for mainnet. Rerun the same command with the same settings to resume an interrupted deployment. After changing the contracts, move the old `chain-945` directory out of `ignition/deployments/` first, because Ignition will not resume a journal with different bytecode. Commit each deployment directory to keep its record. A clean journal deploys a new verifier, hasher, manager and pools. Earlier pools keep their original fee contract and their notes must be redeemed at the pool that accepted them. The verifier-only commands `yarn deploy:bittensor:testnet` and `yarn deploy:bittensor:mainnet` use the same journals.

The stack script spaces its RPC calls and retries reads after rate limits, transient connection failures, and gateway errors. It uses the server's `Retry-After` delay when provided. If the endpoint remains unreliable, keep the deployment journal and set `BITTENSOR_TESTNET_RPC_URL` or `BITTENSOR_MAINNET_RPC_URL` in `.env` to use another endpoint on the same chain.

The verifier uses Bittensor's BN254 addition precompile at `0x09`. It checks a known sum first and falls back to the standard Ethereum address `0x06` if that fails. The stricter verifier requires exactly 256 proof bytes and accepts a pairing only when the precompile returns the 32-byte encoding of `1`. It uses the existing Confluxia v1 proving key and circuit.
