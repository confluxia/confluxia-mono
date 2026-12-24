# Architecture

Confluxia is a set of private TAO pools on Bittensor EVM, together with a Bittensor subnet (SN727 on testnet) that pays miners for bringing traffic to the pools and for relaying withdrawals.

```
   users ──► web app (apps/frontend)  ─┐                       ┌─► validators (bittensor/validator)
             miner CLI (bittensor/miner)├─► backend API ◄── indexer ◄── Bittensor node ◄── pools + relayer manager (contracts)
             relayer (apps/relayer)   ─┘   (apps/backend, PostgreSQL)
```

## Contracts

[contracts](https://github.com/confluxia/confluxia-contracts/blob/main/README.md) holds the on-chain part.

- **Pools** (`TAOConfluxia`). One per denomination: 1, 10, 100 and 1000 TAO, plus a retired 0.1 TAO pool whose notes can still be withdrawn. A deposit adds a commitment to the pool's Merkle tree. A withdrawal proves, with a Groth16 zero-knowledge proof, that the withdrawer knows the secret of one commitment, without saying which one. The proof fixes the recipient, the relayer and the fee.
- **Relayer manager** (`ConfluxiaRelayerManager`). One per network, behind an upgrade proxy. It sets the withdrawal fee that every pool charges, collects the fees for the treasury, and holds the alpha that relayers stake as collateral.

## Backend

[apps/backend](https://github.com/confluxia/confluxia-backend/blob/main/README.md) is a FastAPI service with PostgreSQL. The indexer follows finalized blocks of the local node, stores Confluxia transactions and events, and reads the contracts' and subnet's state. The API answers from the database. It also:

- keeps the private link between miners' hotkeys and their EVM wallets,
- assigns withdrawals to relayers and checks their proofs,
- collects each epoch's reward inputs for the validators.

## Clients

- **Web app** ([apps/frontend](https://github.com/confluxia/confluxia-frontend/blob/main/README.md)): deposits, withdrawals, activity, relayer management, the miner report and the admin pages. Proofs are generated in the browser.
- **Miner CLI** ([bittensor/miner](https://github.com/confluxia/confluxia-miner/blob/main/README.md)): links wallets to a hotkey, deposits and withdraws from the command line, and manages a relayer position.
- **Relayer** ([apps/relayer](https://github.com/confluxia/confluxia-relayer/blob/main/README.md)): polls the backend for withdrawals and sends them, paying the gas, for a fee.
- **Landing page** ([apps/landing](https://github.com/confluxia/confluxia-landing/blob/main/README.md)): the public site at confluxia.io.

## The subnet

Miners earn in two ways:

- **Traffic:** deposits and withdrawals from the EVM wallets they linked to their hotkey.
- **Relaying:** sending other users' withdrawals, with alpha staked as collateral.

Once per epoch, each [validator](https://github.com/confluxia/confluxia-validator/blob/main/README.md) fetches the epoch's inputs from the backend, calculates the weights with the shared `scoring.py`, and commits them on chain. Miners share the epoch's protocol fees by score, up to the miner emission, and the subnet owner gets the rest. See [rewards](rewards.md).

## Privacy

- **The note stays with the user.** The note, its secret and the signing keys never leave the user's device. The backend only receives commitments, proofs and public inputs.
- **Wallet links stay private.** The links between hotkeys and wallets are stored only in the backend. Validators see them to calculate rewards. Public pages show hotkeys and aggregate volume only.
- **Relayers can't redirect funds.** A relayer only receives a proof that is already bound to its recipient and fee.

## Operations

The stack runs with Docker Compose on one server. See [infrastructure](../infrastructure/README.md) and [CI/CD](ci-cd.md). Relaying is described in the [relayer design](relayer-design.md) and the [operating guide](relay-testnet.md).
