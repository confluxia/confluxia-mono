# Confluxia miner

Python 3.11+ CLI for the five V3 pools on Bittensor EVM testnet, chain 945. The CLI uses the Bittensor SDK's native wallet and encrypted EVM keystore. Node.js 22.13+ runs the bundled local proof helper; Node 24 LTS is recommended. No npm install is needed to run it.

## Install

From the miner directory, with Python and Node on PATH:

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install .
confluxia --help
```

For a prebuilt wheel, use `python -m pip install confluxia_miner-0.1.2-py3-none-any.whl` in the same environment. The wheel includes the circuit, public proving key and helper.

## Wallet setup

By default the CLI uses wallet `miner`, hotkey `default`, and the separately encrypted EVM key `default` under `~/.bittensor/wallets`. Select other keys with `--wallet`, `--hotkey`, `--evm-key`, and `--wallet-path` as applicable. To avoid repeating them, set `CONFLUXIA_WALLET` (the wallet or coldkey name), `CONFLUXIA_HOTKEY` and `CONFLUXIA_WALLET_PATH` in the environment or in `.env` in the directory where you run `confluxia`. They become the defaults of those options, and an option on the command line still wins. Use names only, never keys or paths for the names. The EVM key still defaults to `default`. Select another with `--evm-key`. Existing miners can use their own sr25519 hotkey. No coldkey is needed by these commands.

Check existing EVM keys with `btcli evm key list --wallet miner`. Only if needed, create a new hotkey with `btcli wallet new-hotkey -w miner -H default` and an EVM key with `btcli evm key new --wallet miner --name default`. Back up keys securely. Fund the EVM address with **testnet** TAO for the deposit plus gas. The withdrawal signer also needs gas. See [Bittensor wallets](https://www.bittensor.com/docs/concepts/wallets) and [Bittensor EVM](https://www.bittensor.com/docs/guides/evm).

## Commands

```sh
confluxia link --wallet miner --hotkey default --evm 0xYOUR_ADDRESS
confluxia deposit --pool 1 --out prove.txt
confluxia withdraw --pool 1 --note prove.txt
confluxia leaderboard
confluxia status --wallet miner --hotkey default
```

- Link needs both signatures. If the EVM key is not in the wallet's Bittensor keystore, the CLI prints a link to the web app's signing page. Open it with the wallet that holds the key (for example MetaMask), click Sign and paste the signature back into the terminal. The private key never leaves that wallet.
- If the key is in the keystore, the CLI finds the matching encrypted EVM key by public address in the selected wallet and signs for it, so no browser step is needed. This is an application link and does not change native chain address mappings. Linking a non-default EVM key does not change transaction defaults. Select that key with `--evm-key NAME` for transactions.
- Pools are 1, 10, 100, and 1000 TAO. The 0.1 TAO pool is retired: it takes no new deposits, but `withdraw --pool 0.1` still works for an existing note. The CLI confirms the chain and pool denomination and prompts before sending. Use `--yes` for unattended confirmation only if intended.
- Deposit creates a new file with mode 0600 before broadcast, never overwriting an existing file. Without `--out` it prints a randomized filename in the working directory. Anyone with the note can withdraw. Keep it private and backed up. A note file alone does not establish a successful deposit. Check the transaction hash if submission is interrupted before retrying.
- Wait for finalization and indexing before withdrawal. The CLI accepts the same v1 notes as the web app. Use a file or omit `--note` for a hidden prompt. A literal note in arguments can be exposed in shell history and process listings. The helper computes the commitment, tree path and proof locally. It checks the root before proving. Withdrawals default to the signing EVM address. Use `--recipient 0x...` to select another recipient. Protocol fees may apply. The CLI never sends a note to the API.
- Leaderboard ranks linked miners with volume in the last 24 hours. Use `--limit 50` for more rows. The public leaderboard shows full SS58 hotkeys and aggregate volume without requiring a wallet. Update to CLI 0.1.1 for the hotkey field. Status lists the authenticated miner's linked addresses and gross deposit plus withdrawal volumes.

## Relayer positions

Miners earn traffic rewards by default. Relaying is a separate opt-in for the whole hotkey: run `confluxia enable-relayer`, stake, then run the [relayer](../../apps/relayer/README.md). Miners are only assigned withdrawals while the admin has relaying in public mode. `confluxia disable-relayer` stops new assignments. Link as many EVM addresses as you like with `confluxia link`. The gas and fees of all of them count toward the hotkey's weight.

See the [relay guide](../../docs/relay-testnet.md) for staking. `confluxia request-exit` starts the exit delay. Run it again if an admin shortened the delay. After the delay, leave in one of these ways. Each burns the whole position.

- `confluxia exit` returns the alpha. It fails while alpha is missing, so nothing is lost by trying.
- `confluxia redeem --min-tao AMOUNT` pays the position's TAO after the subnet was dissolved. `confluxia collateral --evm 0xYOUR_ADDRESS` shows the amount.
- `confluxia exit --min-alpha-rao AMOUNT` accepts less alpha after a real loss. Do not use it after a hotkey swap: wait until the manager follows the swap, then use a plain `exit`.

CLI 0.1.2 is required for the manager and pools deployed on 16 December 2026.

## Rewards

Validators pay miners through weights, once per epoch (360 blocks on SN727). For that epoch a miner scores:

**What you are paid:** the amounts below are your score. Miners share all protocol fees collected in the epoch in proportion to their scores, so you can be paid less or more than your gas.

**Validators can see your linked wallets:** to calculate rewards, the API shows validators which EVM wallets belong to which hotkey. It does not publish this to anyone else.

- **Gas reward:** the gas that its linked wallets spent on pool deposits and withdrawals, at 100%.
- **Fee reward:** the protocol fee of its withdrawals times a rate from 100% to 200% (150% by default, set by the admin). Use bigger pools to earn more.
- **Relaying:** 120% of the gas of its finalized relays, multiplied by `min(1, stake / 100 TAO)`.

Miners share the epoch's protocol fees in proportion to these scores. The owner takes the rest of the miner emission, which Bittensor burns or recycles.

A relay counts when your operator finalizes a job that the backend assigned to it.

## Development

Run `python -m unittest discover -s tests -v` for the offline tests. `PYTHONPATH=. python tests/verify_proof.py` builds an artificial tree and checks a synthetic proof with a read-only testnet verifier call. No transaction is submitted.

To regenerate the packaged proof helper, install the frontend's locked dependencies (`yarn install` at the repository root) with Yarn 4 and its supported Node version, then run `node build-prover.mjs ../../apps/frontend` here. The script checks the frontend's ceremony manifest and reuses the patched snarkjs and websnark libraries. Rebuild the wheel with `python -m pip wheel --no-deps . -w dist`.

## Network settings

Set `CONFLUXIA_CHAIN_ID` and `CONFLUXIA_NETUID` in the environment or in `.env` in the directory where you run `confluxia`. They default to `945` and `727`. Chain `964` selects Bittensor mainnet. The API origin and pool addresses in the package must be updated for mainnet before it can be used there.
