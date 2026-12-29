#!/usr/bin/env bash
# /opt/delivery-platform/deploy.sh <image tag>
# Pulls the images, applies migrations, restarts, checks; goes back to the
# previous images when the new ones do not become healthy.
set -euo pipefail
cd "$(dirname "$0")"
tag="${1:?Usage: deploy.sh <image tag>}"
[[ "$tag" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "Not an image tag: $tag" >&2; exit 2; }
exec 9>.deploy.lock
flock -n 9 || { echo 'Another deployment is running' >&2; exit 3; }
previous="$(sed -n 's/^IMAGE_TAG=//p' .env)"

use() { sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$1/" .env; }
healthy() {
  docker compose up -d --wait --wait-timeout 240 --remove-orphans \
    && curl -fsS --retry 10 --retry-delay 2 --retry-all-errors http://127.0.0.1:3000/api/v1/health >/dev/null \
    && curl -fsS --retry 5 --retry-delay 2 --retry-all-errors http://127.0.0.1:8081/healthz >/dev/null
}

use "$tag"
if ! { docker compose --profile tools pull --quiet && docker compose run --rm tools; }; then
  use "$previous"
  echo "Images or migrations failed; still running $previous" >&2
  exit 1
fi
if healthy; then
  echo "Running $tag (before: $previous)"
else
  echo "$tag is not healthy, going back to $previous" >&2
  docker compose logs --tail 80 api keycloak >&2 || true
  use "$previous"
  healthy && echo "Back on $previous (the migrations stay applied)" >&2
  exit 1
fi
