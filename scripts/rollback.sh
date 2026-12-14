#!/usr/bin/env bash
set -euo pipefail

# SupportFlow Safe Container Rollback Script
# Restores a previous frontend and/or backend GHCR image version without
# recreating PostgreSQL or touching persistent database volumes.

COMPOSE_DIR="${COMPOSE_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
FRONTEND_TAG=""
BACKEND_TAG=""
HEALTH_TIMEOUT_SECONDS="${HEALTH_TIMEOUT_SECONDS:-90}"

usage() {
  cat <<EOF
Usage: $(basename "$0") [--frontend <tag>] [--backend <tag>]

Options:
  --frontend <tag>   Target GHCR tag for ghcr.io/sparshmajumdar/supportflow-frontend
  --backend  <tag>   Target GHCR tag for ghcr.io/sparshmajumdar/supportflow-backend
  -h, --help         Show this help message

Examples:
  $(basename "$0") --frontend 1.0.0
  $(basename "$0") --backend a1b2c3d4
  $(basename "$0") --frontend 1.0.0 --backend 1.0.0
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --frontend)
      FRONTEND_TAG="${2:-}"
      shift 2
      ;;
    --backend)
      BACKEND_TAG="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$FRONTEND_TAG" && -z "$BACKEND_TAG" ]]; then
  echo "ERROR: Specify at least one of --frontend <tag> or --backend <tag>." >&2
  usage
  exit 1
fi

cd "$COMPOSE_DIR"

if [[ ! -f "docker-compose.yml" ]]; then
  echo "ERROR: docker-compose.yml not found in $COMPOSE_DIR" >&2
  exit 1
fi

if [[ -f ".env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

SERVICES_TO_ROLLBACK=()

if [[ -n "$FRONTEND_TAG" ]]; then
  export FRONTEND_VERSION="$FRONTEND_TAG"
  SERVICES_TO_ROLLBACK+=("frontend")
fi

if [[ -n "$BACKEND_TAG" ]]; then
  export BACKEND_VERSION="$BACKEND_TAG"
  SERVICES_TO_ROLLBACK+=("backend")
fi

echo "Rolling back SupportFlow service(s): ${SERVICES_TO_ROLLBACK[*]}"
echo "PostgreSQL and volume supportflow_postgres_data will NOT be modified."

docker compose pull "${SERVICES_TO_ROLLBACK[@]}"
docker compose up -d --no-deps --no-build "${SERVICES_TO_ROLLBACK[@]}"

wait_for_healthy() {
  local container="$1"
  local elapsed=0

  echo "Waiting for $container to become healthy..."
  while [[ $elapsed -lt $HEALTH_TIMEOUT_SECONDS ]]; do
    local status
    status="$(docker inspect --format='{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container" 2>/dev/null || echo "starting")"
    echo "  $container status: $status"

    if [[ "$status" == "healthy" ]]; then
      return 0
    fi
    if [[ "$status" == "unhealthy" ]]; then
      echo "ERROR: $container reported unhealthy after rollback." >&2
      docker logs --tail=50 "$container" >&2 || true
      return 1
    fi

    sleep 5
    elapsed=$((elapsed + 5))
  done

  echo "ERROR: Timed out waiting for $container health check." >&2
  docker logs --tail=50 "$container" >&2 || true
  return 1
}

if [[ -n "$BACKEND_TAG" ]]; then
  wait_for_healthy "supportflow-backend"
fi

if [[ -n "$FRONTEND_TAG" ]]; then
  wait_for_healthy "supportflow-frontend"
fi

echo "Rollback completed successfully!"
docker compose ps

