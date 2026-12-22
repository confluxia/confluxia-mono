# CI/CD

Each project repository runs its own checks. The umbrella repository deploys to the server.

```
project repo (main)                  umbrella repo                          server
tests + build  ->  passes  ->  dispatch  ->  move submodule pointer  ->  ssh  ->  infrastructure/deploy.sh
```

| Repo | CI (every push and pull request) | Deploys |
|---|---|---|
| confluxia-landing | `yarn build`, Docker build | landing |
| confluxia-frontend | `yarn typecheck`, `yarn build`, Docker build | nginx (it contains the app) |
| confluxia-backend | unit tests with PostgreSQL, Docker build | api and indexer |
| confluxia-contracts | `yarn build`, `yarn typecheck`, `yarn test` | never. Deploy contracts by hand |

The relayer, miner and validator are not deployed automatically.

## What the server does

`infrastructure/deploy.sh` pulls the umbrella repo, updates the submodules, and works out what changed:

- a changed project rebuilds and restarts only its own services,
- a changed `infrastructure/nginx.conf` reloads nginx,
- a changed Compose file is only reported. Apply it by hand, because it can recreate the database.

Before replacing a container it tags the running image as `colfluxia-rollback-<service>:previous`. It then waits for the new containers to be healthy and checks that the app and landing page answer. If anything fails, it restores the previous images and the workflow turns red.

Run it by hand on the server with `infrastructure/deploy.sh`, or `infrastructure/deploy.sh landing` to rebuild a service now. The server's copy of this repo must stay clean: change code through Git, not on the server.

## One-time setup on GitHub

Everything below is done in the GitHub web interface.

**1. Deploy secrets** (umbrella repo, Settings > Secrets and variables > Actions > New repository secret):

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | `213.199.59.182` |
| `DEPLOY_SSH_KEY` | the whole private key file `/root/.ssh/colfluxia_deploy` from the server, including its first and last lines |
| `DEPLOY_KNOWN_HOSTS` | the contents of `/root/.ssh/colfluxia_deploy.known_hosts` on the server |

The matching public key is installed in `/root/.ssh/authorized_keys` with a forced command, so the key can only run `deploy.sh`. It cannot open a shell. Delete the private key file from the server once it is in GitHub.

**2. Token for the project repos.** Create a fine-grained personal access token (Settings > Developer settings): repository access to `confluxia-mono` only, permission "Contents: Read and write". Save it as the secret `UMBRELLA_TOKEN` in confluxia-landing, confluxia-frontend and confluxia-backend. Without it those repos only run CI. Leave the contracts repo without it.

**3. Branch protection** (each repo, Settings > Branches > Add rule for `main`): require a pull request, require the `test` check to pass, and block force pushes. In the umbrella, require nothing but block force pushes. The deploy workflow pushes pointer updates to `main` as the Actions bot, so do not require pull requests there.

## Limits

- Two project pushes in quick succession are deployed one after the other. If a third arrives while one is waiting, the oldest waiting pointer update is dropped. Re-run its CI or `deploy` to catch up.
- Changes to the database schema go out with the backend. Keep them additive.
