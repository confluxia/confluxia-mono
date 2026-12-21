# confluxia-mono

| Folder | Contents |
|---|---|
| `apps/frontend` | Web app (React, Vite) |
| `apps/backend` | API, indexer and freezer (FastAPI, PostgreSQL) |
| `apps/relayer` | Withdrawal relayer |
| `bittensor/miner` | Miner CLI |
| `bittensor/validator` | Validator |
| `contracts` | Solidity contracts (Hardhat) |
| `packages/` | Shared JavaScript packages (`shared`, `sdk`, `types`), empty for now |
| `infrastructure/` | Docker Compose services and nginx config |
| `scripts/` | Repository-wide scripts |
| `docs/` | Design and testnet notes |

## JavaScript

The frontend and contracts are one Yarn workspace with a single lockfile. Use Yarn 4 (`corepack enable`).

```sh
yarn install
yarn dev               # web app
yarn build             # build every workspace
yarn typecheck
yarn test:contracts
```

## Python

Each Python project keeps its own environment. See its README.

## Services

Copy `.env.example` to `.env`, and do the same in `apps/backend` (and `apps/relayer` if you run it). Then, from the root:

```sh
docker compose up -d --build
```
