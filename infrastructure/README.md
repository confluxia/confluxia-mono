# Infrastructure

Docker Compose, nginx and the deploy script for the Confluxia stack. Run `docker compose` from the repository root: the root [compose.yaml](../compose.yaml) includes [compose.yaml](compose.yaml) here. The Compose project is named `colfluxia`.

## Services

| Service | Built from | What it does |
|---|---|---|
| `subtensor` | `ghcr.io/raofoundation/subtensor:testnet` | Bittensor testnet node. Keeps about 256 blocks of state and serves Ethereum and Substrate RPC. |
| `postgres` | `postgres:17` | Database of the API and indexer |
| `api` | `apps/backend` | The Confluxia API, served under `/api` |
| `indexer` | `apps/backend` | Follows the chain and writes indexed data and state to PostgreSQL |
| `nginx` | `apps/frontend` | Serves the web app, and proxies `/api` to the API and `/rpc` to the node |
| `landing` | `apps/landing` | The landing page. nginx proxies `confluxia.io` to it. |
| `relayer` | `apps/relayer` | Optional, profile `relayer`. The private relayer. |
| `relay-freezer` | `apps/backend` | Optional, profile `relay-freezer`. Freezes relayers on proven misconduct. |

The validator is not part of the stack. Run it separately under a process manager, as its [README](https://github.com/confluxia/confluxia-validator/blob/main/README.md) shows. Miners stop being paid for their work when no validator has set weights for about 17 hours. See [rewards](../docs/rewards.md#weights-expire).

## Host requirements

These must exist on the host before `docker compose up`:

- The external Docker volumes named under `volumes:` in [compose.yaml](compose.yaml), for the node's data and PostgreSQL.
- `/etc/colfluxia/postgres-password`, the database password, used as a Docker secret.
- `/etc/colfluxia/relay-freezer`, the freezer's key, only for the `relay-freezer` profile. Readable by container UID 10001.
- Let's Encrypt certificates for `app.confluxia.io` and `confluxia.io` under `/etc/letsencrypt`, and the ACME webroot `/var/www/confluxia-acme`.

## Settings

Copy [.env.example](../.env.example) to `.env` in the repository root, and do the same in `apps/backend`, and in `apps/relayer` if you run it.

| Root `.env` | Default | Purpose |
|---|---|---|
| `CHAIN_ID`, `NETUID` | `945`, `727` | Built into the web app. Keep them in step with `apps/backend/.env`. |
| `PUBLIC_API_URL` | empty | Backend origin built into the web app. Empty keeps API calls on the app's own site. |
| `PUBLIC_RPC_URL` | `/rpc` | RPC built into the web app |
| `PUBLIC_APP_URL` | `https://app.confluxia.io` | Where the landing page's **Launch app** button goes |
| `COMPOSE_PROFILES` | empty | Optional services to run, comma separated: `relayer`, `relay-freezer` |

The backend's settings are listed in its [README](https://github.com/confluxia/confluxia-backend/blob/main/README.md#run-locally).

## nginx

[nginx.conf](nginx.conf) serves:

| Host and path | Goes to |
|---|---|
| `app.confluxia.io/api/` | The API, with rate limits. `/api` alone redirects to the API documentation. |
| `app.confluxia.io/rpc` | The node. POST only, rate-limited, and refused when a browser sends it from another site. |
| `app.confluxia.io/sign` | The web app's signing page, kept out of logs and referrers |
| `app.confluxia.io/` | The web app |
| `confluxia.io` | The landing page |

Plain HTTP redirects to HTTPS, and `www.confluxia.io` redirects to `confluxia.io`.

## Deploy

[deploy.sh](deploy.sh) runs on the server. It pulls this repository, updates the submodules and rebuilds only what changed:

| Changed | Rebuilt and restarted |
|---|---|
| `apps/backend` | `api`, `indexer` |
| `apps/frontend` | `nginx` |
| `apps/landing` | `landing` |
| `infrastructure/nginx.conf` | nginx reloads |
| a Compose file | Only reported. Apply it by hand, because it can recreate the database. |

It keeps the running images for rollback, waits for the new containers to be healthy, checks that the app and landing page answer, and rolls back if anything fails. `infrastructure/deploy.sh landing` rebuilds the named services at once. GitHub Actions run it after each project's CI passes. See [CI/CD](../docs/ci-cd.md).
