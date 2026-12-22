#!/bin/bash
# Deploys what changed since the last deploy. Run by the deploy workflow over SSH, or by hand:
#   infrastructure/deploy.sh            update from GitHub, then rebuild what changed
#   infrastructure/deploy.sh landing    rebuild and restart the named services (api, indexer, nginx, landing)
# Anything the caller sends over SSH is ignored. A failed health check restores the previous images.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
exec 9>/var/lock/colfluxia-deploy.lock
flock -n 9 || { echo "Another deploy is running."; exit 1; }
log() { echo "[deploy $(date -u +%H:%M:%S)] $*"; }

declare -A IMAGE=([api]=confluxia-backend:local [indexer]=confluxia-backend:local [nginx]=confluxia-web:local [landing]=confluxia-landing:local)
services=("$@")

if [ ${#services[@]} -eq 0 ]; then
  if [ -n "$(git status --porcelain --ignore-submodules=all)" ]; then
    echo "The working tree has uncommitted changes. Commit or discard them first."; exit 1
  fi
  old=$(git rev-parse HEAD)
  git pull --ff-only -q
  git submodule update --init --recursive -q
  new=$(git rev-parse HEAD)
  log "update $(git rev-parse --short "$old") -> $(git rev-parse --short "$new")"
  changed=$(git diff --name-only "$old" "$new")
  [ -n "$changed" ] && echo "$changed" | sed 's/^/  changed: /'
  want() { echo "$changed" | grep -qE "$1"; }
  want '^apps/backend$' && services+=(api indexer)
  want '^apps/frontend$' && services+=(nginx)
  want '^apps/landing$' && services+=(landing)
  reload=false
  want '^infrastructure/nginx.conf$' && reload=true
  want '^(infrastructure/compose.yaml|compose.yaml)$' && \
    log "WARNING: a Compose file changed. It is not applied automatically. Review it, then run docker compose up -d."
  want '^(apps/relayer|bittensor/|contracts$)' && \
    log "Note: relayer, miner, validator and contracts are never deployed automatically."
else
  git submodule update --init --recursive -q
  reload=false
fi

if [ ${#services[@]} -eq 0 ] && ! $reload; then log "nothing to deploy"; exit 0; fi

if $reload; then
  docker compose exec -T nginx nginx -t
  docker compose exec -T nginx nginx -s reload
  log "nginx configuration reloaded"
fi
[ ${#services[@]} -eq 0 ] && exit 0
services=($(printf '%s\n' "${services[@]}" | awk '!seen[$0]++'))
for s in "${services[@]}"; do [ -n "${IMAGE[$s]:-}" ] || { echo "Cannot deploy $s"; exit 1; }; done

# Keep the images that are running now.
for s in "${services[@]}"; do
  id=$(docker inspect --format '{{.Image}}' "colfluxia-$s-1" 2>/dev/null || true)
  [ -n "$id" ] && docker tag "$id" "colfluxia-rollback-$s:previous"
done

build=()
for s in "${services[@]}"; do [ "$s" = indexer ] || build+=("$s"); done   # the indexer shares the backend image
log "building: ${build[*]}"
docker compose build "${build[@]}"
log "restarting: ${services[*]}"
docker compose up -d --no-deps "${services[@]}"

healthy() {
  local s=$1 state
  for _ in $(seq 1 40); do
    case $s in
      api|nginx) state=$(docker inspect --format '{{.State.Health.Status}}' "colfluxia-$s-1" 2>/dev/null || true); [ "$state" = healthy ] && return 0 ;;
      *) state=$(docker inspect --format '{{.State.Status}}' "colfluxia-$s-1" 2>/dev/null || true)
         [ "$state" = running ] && [ "$(docker inspect --format '{{.State.Restarting}}' "colfluxia-$s-1")" = false ] && sleep 15 \
           && [ "$(docker inspect --format '{{.State.Status}}' "colfluxia-$s-1")" = running ] && return 0 ;;
    esac
    sleep 3
  done
  return 1
}
site() {
  curl -fsS -o /dev/null -m 10 --resolve app.confluxia.io:443:213.199.59.182 -k https://app.confluxia.io/api/health
  curl -fsS -o /dev/null -m 10 --resolve confluxia.io:443:213.199.59.182 -k https://confluxia.io/
}

failed=false
for s in "${services[@]}"; do healthy "$s" || { log "$s did not become healthy"; failed=true; }; done
$failed || site || { log "the site did not answer"; failed=true; }

if $failed; then
  log "ROLLING BACK"
  for s in "${services[@]}"; do
    docker image inspect "colfluxia-rollback-$s:previous" >/dev/null 2>&1 && docker tag "colfluxia-rollback-$s:previous" "${IMAGE[$s]}"
  done
  docker compose up -d --no-deps --no-build "${services[@]}"
  exit 1
fi
log "deployed: ${services[*]}"
