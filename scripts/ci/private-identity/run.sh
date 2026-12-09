#!/usr/bin/env bash
# Run from any directory after a frozen pnpm install. Docker (local Unix socket),
# Supabase CLI v2.122.0, OpenSSL and Node 22+ required. No .env, hosted project,
# port overrides, persistent volumes, secret-bearing artifacts or sudo needed.
set +x
set -Eeuo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
failure=${1:-none}
case "$failure" in none|private-identity) ;; *) echo 'Unknown control mode' >&2; exit 2;; esac
endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
if [[ -z ${DOCKER_CONTEXT:-} && -n ${DOCKER_HOST:-} ]]; then endpoint=$DOCKER_HOST; fi
[[ $endpoint == unix://* ]] || { echo 'Private acceptance requires a local Docker socket' >&2; exit 1; }
unset NODE_OPTIONS NODE_TLS_REJECT_UNAUTHORIZED
node --test "$here/gate.test.mjs"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/crm-private-ci.XXXXXXXX")
project=crm-private-ci-$(openssl rand -hex 8)
net="$project-net"
db="supabase_db_$project"
mail="$project-mail"
api="$tmp/checkout/apps/api"
sb="$tmp/stack"
stage=initialization
api_pid=''
trap 'echo "Private acceptance failed: ${stage} (line ${LINENO})" >&2' ERR
cleanup() {
  local code=$?
  trap - EXIT ERR
  set +e
  if [[ -n "$api_pid" ]]; then kill "$api_pid" 2>/dev/null; wait "$api_pid" 2>/dev/null; fi
  if [[ -f "$sb/supabase/config.toml" ]]; then
    supabase stop --workdir "$sb" --project-id "$project" --no-backup >/dev/null 2>&1 || code=1
  fi
  if docker container inspect "$mail" >/dev/null 2>&1; then docker rm -f "$mail" >/dev/null || code=1; fi
  if docker network inspect "$net" >/dev/null 2>&1; then docker network rm "$net" >/dev/null || code=1; fi
  rm -rf -- "$tmp" || code=1
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -p "$sb/supabase" "$api/scripts" "$tmp/checkout/supabase"
step() { stage=$1; echo "Private acceptance: $stage"; }

# Los registros limitan las tiradas anónimas POR IP: Docker Hub da 100 cada
# 6 h y ECR Public 500 cada 6 h. Los runners de GitHub Actions comparten IP,
# así que el límite se alcanza sin aviso y el job muere por INFRAESTRUCTURA,
# no por código — un `Data limit exceeded` no dice nada del CRM.
#
# Un límite se disipa en minutos (la ventana es deslizante), así que se
# reintenta con espera creciente. Cualquier OTRO error se propaga de
# inmediato: un fallo real no se reintenta, y reintentar a ciegas podría
# esconderlo.
REGISTRY_LIMIT='data limit exceeded|toomanyrequests|too many requests|rate limit|429'
REGISTRY_ATTEMPTS=6
REGISTRY_DELAY=15

# Descarga una imagen reintentando SOLO ante un límite del registro.
pull_image() {
  local image=$1 attempt=1 delay=$REGISTRY_DELAY
  while true; do
    if docker pull "$image" >/dev/null 2>"$tmp/pull.err"; then
      return 0
    fi
    if ! grep -Eqi "$REGISTRY_LIMIT" "$tmp/pull.err"; then
      echo "No se pudo descargar la imagen $image:" >&2
      cat "$tmp/pull.err" >&2
      return 1
    fi
    if (( attempt >= REGISTRY_ATTEMPTS )); then
      echo "El registro agotó las tiradas anónimas de $image tras $REGISTRY_ATTEMPTS intentos." >&2
      cat "$tmp/pull.err" >&2
      return 1
    fi
    echo "Límite de tiradas del registro para $image: se reintenta en ${delay}s (intento $attempt/$REGISTRY_ATTEMPTS)" >&2
    sleep "$delay"
    attempt=$(( attempt + 1 ))
    delay=$(( delay * 2 ))
  done
}

# Levanta la instancia desechable. Mismo criterio que `pull_image`: solo se
# reintenta lo que es un límite del registro.
start_stack() {
  local attempt=1 delay=$REGISTRY_DELAY
  while true; do
    if "${cli[@]}" start --exclude realtime,imgproxy,postgres-meta,studio,edge-runtime,logflare,mailpit,vector,supavisor >"$tmp/start.log" 2>&1; then
      return 0
    fi
    if ! grep -Eqi "$REGISTRY_LIMIT" "$tmp/start.log"; then
      cat "$tmp/start.log" >&2
      return 1
    fi
    if (( attempt >= REGISTRY_ATTEMPTS )); then
      echo "El registro agotó las tiradas anónimas al levantar la instancia tras $REGISTRY_ATTEMPTS intentos." >&2
      tail -40 "$tmp/start.log" >&2
      return 1
    fi
    echo "Límite de tiradas del registro al levantar la instancia: se reintenta en ${delay}s (intento $attempt/$REGISTRY_ATTEMPTS)" >&2
    sleep "$delay"
    attempt=$(( attempt + 1 ))
    delay=$(( delay * 2 ))
  done
}

step 'allocate isolated services'
# Pick a different range/project every run. Docker or Next refusing to bind is
# fatal; never reuse or stop the process holding a port (including SMTP 465).
base=$((20000 + RANDOM % 25000))
gateway=$((base + 1)); pgport=$((base + 2)); appport=$((base + 5)); mailport=$((base + 6))
origin="http://127.0.0.1:$appport"
sed -e "s/onano-support-ci/$project/" -e "s/54320/$base/" -e "s/54321/$gateway/" \
  -e "s/54322/$pgport/" -e "s/54323/$((base+3))/" -e "s/54324/$((base+4))/" \
  "$root/supabase/ci/config.toml" > "$sb/supabase/config.toml"
docker network create --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 "$net" >/dev/null
cli=(supabase --workdir "$sb" --network-id "$net")
start_stack
for container in "$db" "supabase_kong_$project" "supabase_auth_$project"; do
  [[ $(docker inspect --format '{{ index .Config.Labels "com.supabase.cli.project" }}' "$container") == "$project" ]]
done
"${cli[@]}" status -o env >"$tmp/status" 2>/dev/null
GITHUB_ENV="$tmp/vars" node "$root/scripts/ci/supabase-env.mjs" "$tmp/status" >/dev/null
set -a
# Only values generated by the brand-new CLI project; never source a repo .env.
# shellcheck disable=SC1091  # $tmp/vars se genera en tiempo de ejecución
source "$tmp/vars"
set +a
# Loopback alone is not proof of ownership: verify the allocated published ports.
[[ "$SUPABASE_URL" == "http://127.0.0.1:$gateway" ]]
[[ "$DATABASE_URL" == "postgresql://postgres:"*"@127.0.0.1:$pgport/postgres" ]]
docker port "$db" 5432/tcp | grep -qx "127.0.0.1:$pgport"
docker port "supabase_kong_$project" 8000/tcp | grep -qx "127.0.0.1:$gateway"

step 'run repository migrations'
# Next dev writes generated files and locks. Only the isolated copy gets them.
cp -R "$root/apps/api/src" "$api/"
cp "$root/apps/api/"{next.config.ts,package.json,tsconfig.json} "$api/"
cp "$root/apps/api/scripts/"{db.ts,assert-isolated-target.ts} "$api/scripts/"
ln -s "$root/apps/api/node_modules" "$api/node_modules"
ln -s "$root/node_modules" "$tmp/checkout/node_modules"
ln -s "$root/supabase/migrations" "$tmp/checkout/supabase/migrations"
cd "$api"
tsx="$api/node_modules/.bin/tsx"
DOTENV_CONFIG_PATH=/dev/null "$tsx" scripts/assert-isolated-target.ts
DOTENV_CONFIG_PATH=/dev/null "$tsx" scripts/db.ts migrate >"$tmp/migrate.log" 2>&1
sql() { docker exec -i "$db" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
applied=$(sql -Atc 'select count(*) from public.schema_migrations')
migrations=("$root"/supabase/migrations/*.sql)
[[ "$applied" -eq "${#migrations[@]}" && "$applied" -gt 0 ]]
echo "Applied $applied repository migrations"
{ echo "set crm_test.isolated_staging='synthetic-only';"; cat "$root/supabase/ci/private-runtime.sql"; } | sql >/dev/null 2>&1

step 'configure verified PostgreSQL and SMTP TLS'
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout "$tmp/tls.key" -out "$tmp/tls.crt" >/dev/null 2>&1
docker cp "$tmp/tls.crt" "$db:/tmp/ci.crt"
docker cp "$tmp/tls.key" "$db:/tmp/ci.key"
docker exec -u root "$db" sh -ec 'chown postgres:postgres /tmp/ci.crt /tmp/ci.key; chmod 600 /tmp/ci.key'
sql >/dev/null <<'SQL'
alter system set ssl_cert_file='/tmp/ci.crt';
alter system set ssl_key_file='/tmp/ci.key';
alter system set ssl='on';
select pg_reload_conf();
SQL
pull_image public.ecr.aws/supabase/mailpit:v1.31.3
docker create --name "$mail" --network "$net" -p "127.0.0.1:$mailport:8025" -p 127.0.0.1:465:1025 \
  public.ecr.aws/supabase/mailpit:v1.31.3 --smtp-tls-cert /ci.crt --smtp-tls-key /ci.key \
  --smtp-require-tls --smtp-auth-accept-any --disable-version-check >/dev/null
docker cp "$tmp/tls.crt" "$mail:/ci.crt"
docker cp "$tmp/tls.key" "$mail:/ci.key"
docker start "$mail" >/dev/null

step 'enroll synthetic profiles'
# No shared DB logins are reused. Send generated SQL only over stdin; never
# include passwords in command-line arguments, CI output or the API checkout.
runtime_pw=$(openssl rand -hex 32); operator_pw=$(openssl rand -hex 32)
{
  printf "create role crm_auth_runtime login password '%s' in role crm_credential_writer;\n" "$runtime_pw"
  printf "create role crm_auth_operator login password '%s' in role crm_enrollment_operator;\n" "$operator_pw"
} | sql >/dev/null 2>&1
node --input-type=module - >"$tmp/fixtures.json" <<'JS'
import { randomBytes, randomUUID } from 'node:crypto'
console.log(JSON.stringify(['admin','soporte'].map(role => ({
  role, id: randomUUID(), email: (role === 'admin' ? 'admin' : 'support') + '@example.invalid',
  password: 'Aa1!' + randomBytes(24).toString('base64url'),
}))))
JS
admin_id=$(node -p "require(process.argv[1])[0].id" "$tmp/fixtures.json")
support_id=$(node -p "require(process.argv[1])[1].id" "$tmp/fixtures.json")
sql -v admin_id="$admin_id" -v support_id="$support_id" <"$here/fixture.sql" >/dev/null 2>&1
CRM_DATABASE_CA_PEM="$(<"$tmp/tls.crt")"; export CRM_DATABASE_CA_PEM
CRM_OPERATOR_DATABASE_URL="postgresql://crm_auth_operator:$operator_pw@127.0.0.1:$pgport/postgres" \
  "$tsx" "$here/enroll.ts" "$tmp/fixtures.json"
unset operator_pw DATABASE_URL CRM_OPERATOR_DATABASE_URL

# A recently active legacy session must pick up the rolling expiry; an
# already-expired one must not come back. Both cookies are local-only fixtures.
node --input-type=module - >"$tmp/session-fixture.json" <<'JS'
import { randomBytes } from 'node:crypto'
console.log(JSON.stringify({ live: randomBytes(32).toString('base64url'), expired: randomBytes(32).toString('base64url') }))
JS
live_digest=$(node -pe "require('node:crypto').createHash('sha256').update(require(process.argv[1]).live).digest('hex')" "$tmp/session-fixture.json")
expired_digest=$(node -pe "require('node:crypto').createHash('sha256').update(require(process.argv[1]).expired).digest('hex')" "$tmp/session-fixture.json")
sql -v support_id="$support_id" -v live_digest="$live_digest" -v expired_digest="$expired_digest" >/dev/null <<'SQL'
insert into crm_identity.sessions (digest, user_id, version, expires_at)
select :'live_digest', id, version, now() + interval '8 hours'
  from crm_identity.users where id = :'support_id'
union all
select :'expired_digest', id, version, now() - interval '1 hour'
  from crm_identity.users where id = :'support_id';
SQL

step 'stop owned GoTrue before all private HTTP controls'
docker stop "supabase_auth_$project" >/dev/null
[[ $(docker inspect --format '{{.State.Running}}' "supabase_auth_$project") == false ]]
sql -c "notify pgrst, 'reload schema'" >/dev/null
step 'start isolated API'
(
  export CRM_WEB_ORIGIN="$origin" CRM_PRIVATE_PROVISIONING=disabled
  export CRM_IDENTITY_DATABASE_URL="postgresql://crm_auth_runtime:$runtime_pw@127.0.0.1:$pgport/postgres"
  export CRM_SMTP_HOST=127.0.0.1 CRM_SMTP_USER=ci CRM_MAIL_FROM=noreply@example.invalid
  CRM_SMTP_PASSWORD="$(openssl rand -hex 32)"
  export CRM_SMTP_PASSWORD NODE_EXTRA_CA_CERTS="$tmp/tls.crt"
  export NEXT_TELEMETRY_DISABLED=1 NODE_ENV=development
  exec node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port "$appport"
) >"$tmp/api.log" 2>&1 &
api_pid=$!
for ((i=0; i<90; i++)); do
  kill -0 "$api_pid" || exit 1
  if curl -fsS --max-time 3 "$origin/api/health" >"$tmp/health.json" 2>/dev/null; then break; fi
  sleep 1
done
# Do not run HTTP mutations against another API if Next failed to bind.
kill -0 "$api_pid"
node -e 'let h=require(process.argv[1]); if(!h.ok||h.supabase_url!==process.env.SUPABASE_URL)process.exit(1)' "$tmp/health.json"
step 'HTTP acceptance (GoTrue offline)'
node "$here/http.mjs" "$tmp/fixtures.json" "$appport" "$mailport" "$failure" "$tmp/session-fixture.json" | tee "$tmp/report"
node "$here/gate.mjs" "$tmp/report"
