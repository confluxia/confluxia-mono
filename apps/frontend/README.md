# Confluxia frontend

React, TypeScript, Vite, Tailwind CSS, wagmi, and viem for the Confluxia V3 pools on Bittensor EVM Testnet (chain `945`). Use Node.js 22.13+, 24, or 26 and Yarn 4.19.0.

This is a workspace of the repository root. From the root, run:

```sh
yarn install --immutable
yarn dev
```

Open `http://127.0.0.1:5173`. Vite prints the URL when it starts. This project includes Yarn 4.19.0. You can also run `node .yarn/releases/yarn-4.19.0.cjs install --immutable` and `node .yarn/releases/yarn-4.19.0.cjs dev` directly from the root.

`yarn typecheck` checks the TypeScript. `yarn build` prepares the prover and writes the static application to `apps/frontend/dist/`. `yarn preview` serves that build locally.

The backend API supplies all shared data: pool balances and deposits, fees, treasury, admin roles, volume, activity and the commitments used for withdrawal proofs. See [src/api.ts](src/api.ts). In development Vite proxies `/api` to `http://127.0.0.1`. The app stops with an error if the backend indexes different contracts than `src/config/testnet.ts`.

The RPC is used only for a connected wallet's own transactions: simulating them before signing and reading their receipts. It defaults to the public Bittensor EVM Testnet RPC. Set `VITE_BITTENSOR_TESTNET_RPC_URL` to use another one. `VITE_BITTENSOR_CHAIN_ID` and `VITE_BITTENSOR_NETUID` default to `945` and `727`. See [.env.example](.env.example).

Backend data is finalized, so it trails a confirmed transaction by a few blocks. The app polls faster after a transaction until the backend has reached its block.

## Admin

Connect a wallet that holds `DEFAULT_ADMIN_ROLE` on `ConfluxiaRelayerManager` and select Bittensor EVM Testnet. The sidebar then shows **Admin**, which covers every admin function of the contract: withdrawal fee, treasury, relayer exit delay, admin and freezer roles, delegate hotkey, recorded emissions, frozen relayers and surplus TAO. Following a hotkey swap at once, recording emissions and winding down staking appear only if the deployed contract supports them. Contract upgrades are not part of this page. They go through the timelock with the contracts project's `upgrade` scripts. `feeManager` in `src/config/testnet.ts` must be the manager's proxy address, which stays the same after an upgrade. Freezing needs the separate freezer role, which an admin cannot hold. The contract sets the fee limit and notice period. Any funded wallet can apply a scheduled rate after its deadline or send accrued fees to the current treasury directly.

## Withdrawal notes and proofs

Save the note before signing a deposit. Whoever holds the note can withdraw the deposit. The app keeps the note in memory and sends only the commitment on deposit. On withdrawal, it reconstructs the selected pool's Merkle path, generates the proof in a local Web Worker, and submits the proof and public inputs for a direct withdrawal. The signing wallet pays transaction gas, and the fee contract can deduct a protocol fee. The browser session's Activity list shows transaction hashes and receipt status. Closing or reloading the page clears that list.
The browser requests every public commitment up to the pool's finalized deposit count from `/api/v1/pools/{address}/deposits` in pages of 2,048. It verifies consecutive leaf indices and checks the reconstructed root against the pool's latest root before proving. The contract checks the root again on withdrawal. The note and selected leaf index stay local. If deposits predate the indexed range, recover the missing public deposit events before generating proofs.


Deposits use the pools in [the testnet config](src/config/testnet.ts). Notes include the pool address. Notes for retired pools are not accepted.

While a fee update is pending and not expired, the Pools page shows the current and scheduled rates and the earliest time the update can be applied, in the visitor’s local time. For an increase, the notice links directly to the withdrawal form. The banner stays after that time until the update is applied, cancelled or expires, and the new rate is marked pending activation until the fee manager transaction executes. The current rate always comes from withdrawalFeeBps().

The dev and build scripts use the public Confluxia v1 proving files in `prover/confluxia-groth16-v1/`. The scripts verify them against the [frontend SHA-256 manifest](prover/SHA256SUMS), compile the verified circuit functions into the worker, and copy the proving files into `public/prover/`. To use another copy of the same files, set `CONFLUXIA_PROVER_DIR` to its directory. The circuit and key total approximately 34 MB and are fetched when a user withdraws. The prover uses WebAssembly and blob workers. If the static host enforces a Content Security Policy, configure its worker policies for this runtime.

The proof worker uses the [pinned websnark fork](https://github.com/tornadocash/websnark/tree/4c0af6a8b65aabea3c09f377f63c44e7a58afa6d) and its [matching snarkjs fork](https://github.com/peppersec/snarkjs/tree/869181cfaf7526fe8972073d31655493a04326d5). The included Yarn patch accepts precompiled circuit functions and evaluates ready components iteratively to fit browser worker stacks.

## Indexed activity

The dedicated `/activity` page shows the protocol volume report, finalized network transactions and current wallet session. The report refreshes every 30 seconds from `/api/v1/volume`. The newest page of `/api/v1/activity` refreshes every 15 seconds. Older pages stay fixed while browsing. Vite proxies these requests through the local nginx service.

Use **Apply filters** in Network activity to search by method, pool, block number, caller or withdrawal recipient. Entering a recipient selects Withdraw. Choose Other method to enter an exact contract function name. Older and Newer keep the applied filters. **Reset** clears the search and returns to the newest transactions. These filters leave the volume report and session history unchanged.

Volume is the sum of successful gross deposits and withdrawals during the selected period, limited to indexed history. The start and latest block times appear below the table. Zero means no matching volume in that range. The existing on-chain pool balance is a separate measurement.

## Pages

- `/pools` handles deposits and withdrawals. A note can be withdrawn with your own wallet, or through a relayer. In public mode you can choose the relayer.
- `/activity` shows finalized volume, pool transaction counts, network activity and transactions submitted in this session. Tap or focus a chart bar to inspect its interval.
- `/miners` covers both miner roles. **Traffic makers** ranks public hotkeys by 24-hour volume. **My miner** shows a miner's own registration, stake, relay earnings, jobs and traffic after it signs a `miner_status` challenge. Sign the exact displayed UTF-8 message with your sr25519 hotkey outside the browser and paste only the hex signature. Leaving this page clears the private report.
- `/relayer` manages your relayer with the connected wallet: check the hotkey link, turn relaying on or off with a hotkey signature, stake alpha, request an exit, exit and redeem. In public mode it also lists the staked relayers. The Admin page switches between private mode (our relayer) and public mode (miners).
- `/admin` shows management controls only to wallets with the relayer manager's admin role on chain 945. Other visitors see Pools.
