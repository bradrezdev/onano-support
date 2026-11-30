#!/usr/bin/env bash
# Synthetic, offline rehearsal. Never accept an existing database or container.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
scenario=${1:-cutover}
if [[ $# -gt 1 || ($scenario != cutover && $scenario != pilot) ]]; then
  echo 'Usage: bash scripts/dev/backup-private-identity.sh [pilot|cutover]' >&2; exit 2
fi
endpoint=$(docker context inspect --format '{{(index .Endpoints "docker").Host}}')
if [[ -z ${DOCKER_CONTEXT:-} && -n ${DOCKER_HOST:-} ]]; then endpoint=$DOCKER_HOST; fi
[[ $endpoint == unix:///* ]] || { echo 'Local Docker socket required.' >&2; exit 2; }
unset DOCKER_CONTEXT DOCKER_HOST
local_docker() { docker --host "$endpoint" "$@"; }

work=$(mktemp -d "${TMPDIR:-/tmp}/crm-identity-restore.XXXXXXXX")
backup="$work/backup"
mkdir "$backup"
stage=initialization
cleanup() {
  local rc=$? file id
  trap - EXIT
  for file in "$work/source.cid" "$work/destination.cid"; do
    [[ -s $file ]] || continue
    id=$(<"$file")
    local_docker rm -fv "$id" >/dev/null || rc=1
  done
  rm -rf -- "$work" || rc=1
  if [[ $rc != 0 ]]; then echo "FAIL: $stage (sensitive diagnostics suppressed)" >&2; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start_cluster() {
  local file="$work/$1.cid"
  local_docker create --cidfile "$file" --network none --log-driver none \
    --tmpfs /var/lib/postgresql/data:rw,nosuid,nodev,size=400m \
    -e POSTGRES_HOST_AUTH_METHOD=trust postgres:15 -c listen_addresses='' -c wal_level=logical >/dev/null
  db=$(<"$file")
  local_docker start "$db" >/dev/null
  # initdb uses its own temporary postmaster. Wait for the final PID 1.
  for ((i=0; i<90; i++)); do
    if local_docker exec "$db" sh -c 'test "$(cat /proc/1/comm)" = postgres && pg_isready -q -U postgres'; then return; fi
    sleep 1
  done
  return 1
}
sql() {
  local_docker exec -i "$db" psql -XqAt --no-password --set=ON_ERROR_STOP=1 \
    --dbname=postgres --username="$1" "${@:2}"
}
bootstrap() {
  # Only the external objects needed by repository migrations; no GoTrue
  # service, no legacy password column and no copy of any auth credential.
  sql postgres <scripts/dev/backup-private-platform.sql
}
fixture() {
  node scripts/dev/backup-private-fixture.mjs "$1" "$work" "$scenario"
}
stage='source bootstrap'
start_cluster source
bootstrap
for migration in supabase/migrations/*.sql; do
  stage="migration ${migration##*/}"
  sql postgres -1 <"$migration" >/dev/null 2>/dev/null
done
stage='synthetic enrollment and pre-cutover parity'
fixture seed | sql postgres >/dev/null 2>/dev/null
if [[ $scenario == cutover ]]; then
  sql postgres <supabase/operator/private-profile-cutover.sql >/dev/null
else
  # The pilot may retain legacy-only profiles. This file models an already
  # restored external UUID anchor; it cannot recreate a GoTrue login.
  sql postgres -c "INSERT INTO auth.users(id,email) VALUES (gen_random_uuid(),'legacy-only@example.invalid')"
  sql postgres -c 'COPY (SELECT id FROM auth.users ORDER BY id) TO STDOUT' >"$backup/pilot-anchors.copy"
fi
fixture active | sql crm_auth_runtime >/dev/null 2>/dev/null

stage='capture (quiescent source)'
# Private data is opt-IN by column, not "users minus known token fields".
# Table definitions, policies, functions and ACLs travel, not cluster logins.
local_docker exec "$db" pg_dump -U postgres -d postgres -Fc --no-owner \
  --schema=public --schema=crm_identity --exclude-table-data='crm_identity.*' \
  >"$backup/crm.dump"
columns='id,email,password_hash,created_at,version,last_sign_in_at'
sql postgres -c "COPY (SELECT $columns FROM crm_identity.users ORDER BY id) TO STDOUT" \
  >"$backup/users.copy"
fixture seal
stage='disconnect source'
local_docker rm -fv "$db" >/dev/null
rm "$work/source.cid"

stage='destination bootstrap'
start_cluster destination
bootstrap
if [[ $scenario == pilot ]]; then
  fixture check
  sql postgres -c 'COPY auth.users (id) FROM STDIN' <"$backup/pilot-anchors.copy"
fi
sql postgres <<'SQL'
CREATE ROLE crm_credential_writer NOLOGIN;
CREATE ROLE crm_enrollment_operator NOLOGIN;
DROP SCHEMA public;
SQL
stage='verify files before restoring'
fixture check
restore_section() {
  local_docker exec -i "$db" pg_restore --username=postgres --dbname=postgres \
    --exit-on-error --no-owner --section="$1" <"$backup/crm.dump"
}
stage='restore schemas'
restore_section pre-data >/dev/null
# Extension objects are not included by a schema-filtered pg_dump.
sql postgres -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS pg_trgm;' >/dev/null
stage='restore durable rows'
sql postgres -c "COPY crm_identity.users ($columns) FROM STDIN" <"$backup/users.copy" 2>/dev/null
restore_section data >/dev/null 2>/dev/null
stage='restore and validate indexes, foreign keys, triggers and grants'
restore_section post-data >/dev/null
sql postgres <<'SQL'
GRANT crm_credential_writer TO crm_auth_runtime;
GRANT crm_enrollment_operator TO crm_auth_operator;
SQL

stage='verify UUID, role, effective permissions and stored verifier'
fixture identity | sql postgres -c 'SET ROLE service_role' -f - | fixture expect-true
fixture fk | sql postgres | fixture expect-true
echo "PASS: $scenario profile FK"
fixture lookup | sql crm_auth_runtime 2>/dev/null | fixture verify-phc
echo 'PASS: restored UUID, custom role, permissions and Argon2id'
stage='reject previously active sessions and recovery links'
fixture expired | sql crm_auth_runtime 2>/dev/null | fixture expect-true
echo 'PASS: old session and reset rejected'
stage='new private session on restored active profile'
fixture fresh | sql crm_auth_runtime 2>/dev/null | fixture expect-true
echo 'PASS: fresh session resolved to the restored account'
stage='verify dedicated privileges on the destination'
sql postgres <scripts/dev/backup-private-privileges.sql | fixture expect-true
echo 'PASS: dedicated privileges'
