# confluxia

Umbrella repository. Each project below is its own repository, included as a Git submodule.

| Folder | Repository |
|---|---|
| `apps/landing` | confluxia-landing (https://confluxia.io) |
| `apps/frontend` | confluxia-frontend |
| `apps/backend` | confluxia-backend |
| `apps/relayer` | confluxia-relayer |
| `bittensor/miner` | confluxia-miner |
| `bittensor/validator` | confluxia-validator |
| `contracts` | confluxia-contracts |

`infrastructure/` (Docker Compose and nginx), `docs/` and the root `compose.yaml` live here.

```sh
git clone --recurse-submodules git@github.com:confluxia/confluxia-mono.git
git submodule update --init --recursive   # after a pull
```

Commit inside a project first and push it, then commit the updated pointer here.

Copy `.env.example` to `.env`, and do the same in `apps/backend` (and `apps/relayer` if you run it). Then, from this folder:

```sh
docker compose up -d --build
```
