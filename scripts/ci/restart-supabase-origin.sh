#!/usr/bin/env bash
# Reanuda el stack efímero original después del ensayo de restauración.
set -euo pipefail

project=${ORIGIN_PROJECT:?falta ORIGIN_PROJECT}
db=${ORIGIN_DB_CONTAINER:?falta ORIGIN_DB_CONTAINER}
api=${SUPABASE_URL:?falta SUPABASE_URL}
key=${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:?falta la clave publicable}
wait_seconds=${ORIGIN_READY_TIMEOUT:-60}

services=(
  "supabase_rest_${project}"
  "supabase_auth_${project}"
  "supabase_storage_${project}"
  "supabase_kong_${project}"
)
containers=("$db" "${services[@]}")

fail() {
  echo "::error::$*" >&2
  local container
  for container in "${containers[@]}"; do
    echo "--- ${container} ---" >&2
    docker inspect --format '{{json .State}}' "$container" >&2 || true
    docker logs --tail 40 "$container" >&2 || true
  done
  exit 1
}

is_running() {
  [[ "$(docker inspect --format '{{.State.Running}}' "$1")" == true ]]
}

db_ready() {
  docker exec "$db" pg_isready -q -h 127.0.0.1 -p 5432 -U postgres -d postgres
}

api_ready() {
  local container
  for container in "${containers[@]}"; do
    is_running "$container" || return 1
  done
  curl -fsS --max-time 4 -H "apikey: $key" "${api%/}/auth/v1/health" >/dev/null
}

wait_for() {
  local probe=$1 deadline=$((SECONDS + wait_seconds))
  while ! "$probe" 2>/dev/null; do
    if ! is_running "$db" || (( SECONDS >= deadline )); then return 1; fi
    sleep 2
  done
}

docker start "$db" || fail "Docker no pudo iniciar la base de origen: $db"
wait_for db_ready || fail "PostgreSQL de origen no aceptó conexiones: $db"
docker start "${services[@]}" || fail "Docker no pudo iniciar los servicios del origen"
wait_for api_ready || fail "Los servicios del origen no estuvieron listos en $api"
echo "Origen reanudado: PostgreSQL acepta conexiones y la API responde."
