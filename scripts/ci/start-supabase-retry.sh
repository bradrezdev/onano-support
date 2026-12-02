#!/usr/bin/env bash
# Levanta la instancia efímera de Supabase reintentando SOLO ante un límite
# de tiradas del registro.
#
# Docker Hub permite 100 tiradas anónimas por IP cada 6 h y ECR Public 500.
# Los runners de GitHub Actions comparten IP, así que el límite se alcanza sin
# aviso y el job muere por INFRAESTRUCTURA, no por código: un `Data limit
# exceeded` no dice nada del CRM. Un límite se disipa en minutos (la ventana
# es deslizante), así que se reintenta con espera creciente.
#
# Cualquier OTRO error se propaga de inmediato: un fallo real no se reintenta,
# y reintentar a ciegas podría esconderlo.
#
# Uso: start-supabase-retry.sh <log> [argumentos del CLI...]
set -Eeuo pipefail

log=${1:?falta el archivo de log}
shift
attempts=${REGISTRY_ATTEMPTS:-6}
delay=${REGISTRY_DELAY:-15}
limit='data limit exceeded|toomanyrequests|too many requests|rate limit|429'

for attempt in $(seq 1 "$attempts"); do
  if supabase start "$@" >"$log" 2>&1; then
    exit 0
  fi
  if ! grep -Eqi "$limit" "$log"; then
    echo "::error::No se pudo levantar la instancia efímera"
    tail -60 "$log" >&2
    exit 1
  fi
  if [ "$attempt" -ge "$attempts" ]; then
    echo "::error::El registro agotó las tiradas anónimas tras $attempts intentos"
    tail -60 "$log" >&2
    exit 1
  fi
  echo "::notice::Límite de tiradas del registro: se reintenta en ${delay}s (intento $attempt/$attempts)"
  sleep "$delay"
  delay=$(( delay * 2 ))
done
