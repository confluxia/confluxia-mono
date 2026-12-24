# confluxia

Private TAO pools on Bittensor EVM, and the Bittensor subnet that pays miners for bringing traffic to them and relaying withdrawals. The app runs at https://app.confluxia.io, on Bittensor EVM testnet (chain 945, subnet 727).

This is the umbrella repository. Each project below is its own repository, included as a Git submodule.

| Folder | Repository | What it is |
|---|---|---|
| [`apps/frontend`](https://github.com/confluxia/confluxia-frontend/blob/main/README.md) | confluxia-frontend | The web app |
| [`apps/backend`](https://github.com/confluxia/confluxia-backend/blob/main/README.md) | confluxia-backend | API and chain indexer |
| [`apps/relayer`](https://github.com/confluxia/confluxia-relayer/blob/main/README.md) | confluxia-relayer | Sends users' withdrawals for a fee |
| [`apps/landing`](https://github.com/confluxia/confluxia-landing/blob/main/README.md) | confluxia-landing | The landing page at https://confluxia.io |
| [`bittensor/miner`](https://github.com/confluxia/confluxia-miner/blob/main/README.md) | confluxia-miner | Miner CLI: link wallets, deposit, withdraw, stake |
| [`bittensor/validator`](https://github.com/confluxia/confluxia-validator/blob/main/README.md) | confluxia-validator | Calculates and commits miner weights |
| [`contracts`](https://github.com/confluxia/confluxia-contracts/blob/main/README.md) | confluxia-contracts | Pools and the relayer manager |

[`infrastructure/`](infrastructure/README.md) (Docker Compose, nginx and the deploy script), `docs/` and the root `compose.yaml` live here.

## Documentation

- [Architecture](docs/architecture.md): how the parts fit together
- [Miner rewards](docs/rewards.md): how miners are scored and paid
- [Relayer design](docs/relayer-design.md) and [operating the relay](docs/relay-testnet.md)
- [Infrastructure](infrastructure/README.md) and [CI/CD](docs/ci-cd.md)

## Get started

```sh
git clone --recurse-submodules git@github.com:confluxia/confluxia-mono.git
git submodule update --init --recursive   # after a pull
```

Copy `.env.example` to `.env`, and do the same in `apps/backend` (and in `apps/relayer` if you run it). Then, from this folder:

```sh
docker compose up -d --build
```

The stack needs a few files and volumes on the host first. See [infrastructure](infrastructure/README.md#host-requirements).

## Making changes

Commit inside a project first and push it, then commit the updated pointer here. Pushing to `main` of the frontend, backend or landing page deploys it once its CI passes. See [CI/CD](docs/ci-cd.md).
