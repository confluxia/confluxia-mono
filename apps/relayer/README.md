# Confluxia relayer

A relayer submits users' withdrawals from its own wallet and is paid 0.05% out of the withdrawn amount. Users need no gas. It fetches work from the Confluxia backend, so it needs no public address or open port.

The backend checks each proof before handing it out. A proof names the recipient, the relayer and the fee, so a relayer cannot redirect funds or take more.

## Modes

An admin picks the mode on the web app's Admin page. The on/off switch there only stops public mode.

- **Private:** every withdrawal goes to one relayer, the address the admin set. It needs only its EVM private key and TAO for gas: no miner, stake or opt-in. It earns the relay fee, not subnet rewards.
- **Public:** miners relay. The backend picks one at random for each withdrawal, with a chance in proportion to its staked alpha. With the [miner CLI](../../bittensor/miner/README.md): register the hotkey, `confluxia link` the operator address, `confluxia stake` and `confluxia enable-relayer`. Keep TAO on the operator address for gas. The web app's Relayer page can also stake, exit and switch relaying on or off.

The relayer reads the mode from the backend and follows a change by itself.

## Run

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install .
cp .env.example .env    # then set CONFLUXIA_EVM_PRIVATE_KEY in .env
chmod 600 .env
confluxia-relayer
```

It polls every 5 seconds until you stop it. `--max-gas-tao` (default 0.01) is the most gas paid for one withdrawal, and `--once` stops after one.

In private mode that is all: no miner, Bittensor wallet or hotkey. In public mode the relayer is a miner's, so also pass `--wallet` and `--hotkey` (or set `CONFLUXIA_WALLET` and `CONFLUXIA_HOTKEY`), and stop it before `confluxia request-exit`.

The key is read from the environment or from `.env` in the directory where you run the command. It is stored unencrypted, so use a key made for this relayer, keep only what gas needs on it, and never commit `.env` (it is in `.gitignore`).

## Run with Docker

From the root of the repository, set the key in `apps/relayer/.env` as above and enable the service in the root `.env`:

```sh
COMPOSE_PROFILES=relayer
```

```sh
docker compose up -d --build relayer
docker compose logs -f relayer
```

With that line, `docker compose build` and `docker compose up -d` include the relayer. Without it they leave it out. Removing the line does not stop a container that is already running: run `docker compose --profile relayer rm -sf relayer`. After a change to `apps/relayer/.env`, run `docker compose up -d relayer` again.

The container gets the key as an environment variable, which anyone with access to Docker on the host can read. The image has no Bittensor wallet, so it serves private mode only. Run one relayer per key: stop any other copy that uses the same one.

## Development

`python -m unittest discover -s tests`. The tests are offline.
