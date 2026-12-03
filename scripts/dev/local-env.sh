#!/usr/bin/env bash
# Escribe los archivos .env de la app contra la instancia LOCAL de Supabase.
#
# El destino de desarrollo es el stack local (Supabase CLI + Docker), que es
# persistente (volumen Docker) y está aislado tanto del CI como del proyecto
# alojado anterior. Este script lee las claves del stack vivo —no las lleva
# escritas— y deja las variables en `apps/api/.env.stack` y
# `apps/web/.env.stack` (el entorno REAL, `apps/*/.env`, no se toca).
#
# La identidad del CRM es propia (`crm_identity.users`): este script deja el
# stack listo para ese camino.
#   · TLS en el PostgreSQL local (el pool de identidad exige TLS verificado y
#     el stack no lo trae de fábrica). El certificado vive en el volumen de
#     datos, así que sobrevive a recrear el contenedor.
#   · Dos logins dedicados con permiso mínimo: `crm_auth_runtime` (la API) y
#     `crm_auth_operator` (el operador que inscribe cuentas). Sus claves se
#     generan aquí y nunca salen por pantalla.
#   · El DSN del operador se guarda FUERA del repo (en el directorio del
#     stack) porque la API no lo necesita: solo lo necesita el terminal del
#     operador.
#
# Variables de Twilio (webhook entrante): se COPIAN si están en el entorno y
# nunca se inventan valores.
#   · TWILIO_AUTH_TOKEN — la credencial con la que se valida la firma del
#     webhook. Sin ella el webhook responde 503: la validación nunca se omite.
#   · WEBHOOK_BASE_URL — el origen PÚBLICO del webhook (p. ej.
#     http://localhost:3000). La firma se valida contra `WEBHOOK_BASE_URL` +
#     ruta + query string, nunca contra `request.url`. Sin ella el webhook
#     responde 503.
# Para que sobrevivan a la regeneración del `.env`, expónlas antes de correr
# el script:
#   export TWILIO_AUTH_TOKEN=... WEBHOOK_BASE_URL=http://localhost:3000
#   bash scripts/dev/local-env.sh
#
# El `.env` anterior (proyecto alojado) se conserva como `.env.legacy`: ese
# proyecto es la fuente de recuperación del historial y se consulta a mano,
# nunca se escribe.
#
#   bash scripts/dev/local-env.sh
set -euo pipefail
umask 077

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STACK_DIR="${SUPABASE_STACK_DIR:-$HOME/supabase-dev/onano-support-dev}"

if [ ! -f "${STACK_DIR}/supabase/config.toml" ]; then
  echo "No encuentro el stack local en ${STACK_DIR}." >&2
  echo "Cópialo desde supabase/ci/config.toml y arranca con 'supabase start'." >&2
  exit 1
fi

cd "${STACK_DIR}"
supabase status -o env > /tmp/sb-local-env.sh

read_env() {
  # Imprime el valor de una clave del archivo `supabase status -o env`,
  # sin las comillas que la CLI pone alrededor.
  python3 - "$1" <<'PY'
import sys
key = sys.argv[1]
for line in open('/tmp/sb-local-env.sh'):
    line = line.strip()
    if line.startswith(key + '='):
        value = line.split('=', 1)[1].strip()
        if len(value) >= 2 and value[0] == value[-1] == '"':
            value = value[1:-1]
        print(value)
        break
PY
}

API_URL="$(read_env API_URL)"
SECRET_KEY="$(read_env SECRET_KEY)"
PUBLISHABLE_KEY="$(read_env PUBLISHABLE_KEY)"
DB_URL="$(read_env DB_URL)"
DB_PORT="$(python3 -c 'import sys,urllib.parse;print(urllib.parse.urlparse(sys.argv[1]).port or 5432)' "$DB_URL")"

# Las variables de Twilio SOLO se copian si el entorno las trae: el script
# nunca inventa una credencial. Sin ellas el webhook entrante responde 503.
TWILIO_AUTH_TOKEN="${TWILIO_AUTH_TOKEN:-}"
WEBHOOK_BASE_URL="${WEBHOOK_BASE_URL:-}"

if [ -z "${API_URL}" ] || [ -z "${SECRET_KEY}" ] || [ -z "${PUBLISHABLE_KEY}" ] || [ -z "${DB_URL}" ]; then
  echo "El stack local no publicó todas las claves. ¿Está corriendo 'supabase start'?" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Identidad privada: TLS en el PostgreSQL local.
# ---------------------------------------------------------------------------
TLS_DIR="${STACK_DIR}/pg-tls"
DB_CONTAINER="supabase_db_$(basename "${STACK_DIR}")"

mkdir -p "${TLS_DIR}"
if [ ! -f "${TLS_DIR}/cert.pem" ] || [ ! -f "${TLS_DIR}/key.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -keyout "${TLS_DIR}/key.pem" -out "${TLS_DIR}/cert.pem" \
    -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1
  chmod 600 "${TLS_DIR}/key.pem"
fi

docker cp "${TLS_DIR}/cert.pem" "${DB_CONTAINER}:/var/lib/postgresql/data/server.crt" >/dev/null
docker cp "${TLS_DIR}/key.pem" "${DB_CONTAINER}:/var/lib/postgresql/data/server.key" >/dev/null
docker exec -u root "${DB_CONTAINER}" chown postgres:postgres \
  /var/lib/postgresql/data/server.crt /var/lib/postgresql/data/server.key
docker exec -u root "${DB_CONTAINER}" chmod 644 /var/lib/postgresql/data/server.crt
docker exec -u root "${DB_CONTAINER}" chmod 600 /var/lib/postgresql/data/server.key
# `alter system` no corre dentro de una transacción: una sentencia por turno.
docker exec "${DB_CONTAINER}" psql -U supabase_admin -d postgres -XqAt -c "alter system set ssl='on'"
docker exec "${DB_CONTAINER}" psql -U supabase_admin -d postgres -XqAt \
  -c "alter system set ssl_cert_file='/var/lib/postgresql/data/server.crt'"
docker exec "${DB_CONTAINER}" psql -U supabase_admin -d postgres -XqAt \
  -c "alter system set ssl_key_file='/var/lib/postgresql/data/server.key'"
docker exec "${DB_CONTAINER}" psql -U supabase_admin -d postgres -XqAt -c "select pg_reload_conf()" >/dev/null

# ---------------------------------------------------------------------------
# Identidad privada: logins dedicados con privilegio mínimo.
# ---------------------------------------------------------------------------
runtime_pw="$(openssl rand -hex 24)"
operator_pw="$(openssl rand -hex 24)"
# Las claves viajan por stdin (nunca en argumentos ni en la salida) y se
# escapan con %L, así que no dependen de comillas sanas.
{
  printf "do \$\$ begin if exists (select from pg_roles where rolname='crm_auth_runtime') then execute format('alter role crm_auth_runtime login password %%L', '%s'); else execute format('create role crm_auth_runtime login password %%L in role crm_credential_writer', '%s'); end if; end \$\$; " "$runtime_pw" "$runtime_pw"
  printf "do \$\$ begin if exists (select from pg_roles where rolname='crm_auth_operator') then execute format('alter role crm_auth_operator login password %%L', '%s'); else execute format('create role crm_auth_operator login password %%L in role crm_enrollment_operator', '%s'); end if; end \$\$; " "$operator_pw" "$operator_pw"
} | docker exec -i "${DB_CONTAINER}" psql -U supabase_admin -d postgres -XqAt -v ON_ERROR_STOP=1 >/dev/null

# El DSN del operador NO va en el repo: la API no lo necesita.
printf 'export CRM_OPERATOR_DATABASE_URL=%s\nexport CRM_DATABASE_CA_PEM=%s\n' \
  "postgresql://crm_auth_operator:${operator_pw}@127.0.0.1:${DB_PORT}/postgres" \
  "'$(cat "${TLS_DIR}/cert.pem")'" > "${STACK_DIR}/private-operator.env"
chmod 600 "${STACK_DIR}/private-operator.env"

# El entorno REAL (apps/*/.env) NO se toca: ese archivo apunta al proyecto de
# Supabase en la nube, que es la base de datos del CRM. Este script escribe la
# configuracion del stack local DESECHABLE en apps/*/.env.stack, y quien quiera
# trabajar contra el stack local la carga en su shell:
#   set -a; . apps/api/.env.stack; set +a
# Asi nadie puede borrar por accidente las credenciales del entorno real.

cat > "${REPO_ROOT}/apps/api/.env.stack" <<EOF
# Stack LOCAL de Supabase CLI + Docker. Generado por scripts/dev/local-env.sh.
# Cargalo en la shell para trabajar contra el stack:
#   set -a; . apps/api/.env.stack; set +a
SUPABASE_URL=${API_URL}
SUPABASE_SECRET_KEY=${SECRET_KEY}
NEXT_PUBLIC_SUPABASE_URL=${API_URL}
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${PUBLISHABLE_KEY}
DATABASE_URL=${DB_URL}
${TWILIO_AUTH_TOKEN:+TWILIO_AUTH_TOKEN=${TWILIO_AUTH_TOKEN}}
${WEBHOOK_BASE_URL:+WEBHOOK_BASE_URL=${WEBHOOK_BASE_URL}}

# Identidad privada del CRM.
CRM_WEB_ORIGIN=http://localhost:5173
CRM_PRIVATE_PROVISIONING=enabled
CRM_IDENTITY_DATABASE_URL=postgresql://crm_auth_runtime:${runtime_pw}@127.0.0.1:${DB_PORT}/postgres
CRM_DATABASE_CA_PEM='$(cat "${TLS_DIR}/cert.pem")'
EOF

cat > "${REPO_ROOT}/apps/web/.env.stack" <<EOF
# Stack LOCAL de Supabase CLI + Docker. Generado por scripts/dev/local-env.sh.
# El SPA y la API COMPARTEN ORIGEN: el proxy de Vite (/api → localhost:3000)
# hace de puente. Con la variable vacía el fetch es a /api/* sobre el mismo
# origen, así que NO hace falta CORS — y no debe haberlo: el servicio de
# Vercel no puede emitir middleware y el guard de origen vive en la capa de
# auth de la API.
VITE_API_BASE_URL=
VITE_SUPABASE_URL=${API_URL}
VITE_SUPABASE_ANON_KEY=${PUBLISHABLE_KEY}
EOF

echo "Listo: apps/api/.env.stack y apps/web/.env.stack apuntan al stack local."
echo "El entorno real (apps/*/.env) NO se toco: sigue apuntando al proyecto en la nube."
echo "Para trabajar contra el stack local:"
echo "  set -a; . ${REPO_ROOT}/apps/api/.env.stack; set +a"
echo "Identidad privada: logins dedicados creados y TLS habilitado en PostgreSQL."
echo "Para inscribir una cuenta (terminal del operador):"
echo "  set -a; . ${STACK_DIR}/private-operator.env; set +a"
echo "  pnpm --filter @crm/api exec tsx scripts/private-identity.ts enroll <uuid-del-perfil>"
