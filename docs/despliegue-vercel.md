# Despliegue en Vercel (servicios `api` + `web`)

El CRM se despliega en Vercel como **dos servicios** bajo un mismo dominio
(`vercel.json`):

| Servicio | Root       | Framework | Responde a                        |
|----------|------------|-----------|-----------------------------------|
| `api`    | `apps/api` | nextjs    | `/api/*`                          |
| `web`    | `apps/web` | vite      | todo lo demás (SPA de React Router) |

El directorio raíz del proyecto de Vercel es **la raíz del repositorio**, para
que se aplique el `vercel.json`.

---

## 1 · Las restricciones de un servicio (no negociables)

Un `services` de Vercel **no puede emitir middleware**:

> "Middleware is not supported inside a service"
> "The Edge runtime is not supported inside a service. A service that emits a Function with Edge Runtime is rejected at deploy."

Y renombrar `middleware.ts` a `proxy.ts` **no lo arregla**: dentro de un
service el proxy nunca se ejecuta (`vercel/vercel#16915`, abierto), así que el
control de seguridad se despliega sin correr. Un guard que no se ejecuta es
peor que no tener guard.

De ahí salen tres reglas del repo:

1. **No existe `apps/api/src/middleware.ts` ni `src/proxy.ts`.** El guard de
   origen vive en `apps/api/src/lib/origin-guard.ts` y lo aplica
   `requireUser` (`apps/api/src/lib/auth.ts`), que es la puerta que ya cruzan
   todas las rutas. `src/deploy-shape.test.ts` lo fija.
2. **Ninguna ruta `/api/*` puede quedar prerenderizada**: una prerender
   function dentro de un service devuelve el `NOT_FOUND` de la plataforma.
3. **La puerta de build**: `pnpm --filter @crm/api exec tsx
   scripts/assert-no-edge-output.ts` corre en CI **después** del build y falla
   si el build emite Edge o prerenderiza `/api/*`. Es la puerta que habría
   puesto el deploy en rojo **antes** del push.

### Cómo comprobar que la puerta se pone roja

```bash
git show HEAD~1:apps/api/src/middleware.ts > apps/api/src/middleware.ts   # el middleware viejo
pnpm --filter @crm/api build
pnpm --filter @crm/api exec tsx scripts/assert-no-edge-output.ts          # FALLA (exit 1)
rm apps/api/src/middleware.ts
```

En el CI, el mismo efecto se prueba con `workflow_dispatch` y
`controlled_failure=deploy-shape`.

---

## 2 · Sin CORS: la SPA y la API comparten origen

- En **producción**: `vercel.json` enruta `/api/*` al servicio `api` y el
  resto al `web`, todo bajo el mismo dominio. El navegador habla con un solo
  origen → **no hay preflight** y no hay `Access-Control-Allow-*` que mandar.
- En **desarrollo**: `VITE_API_BASE_URL` va **vacío** y el proxy de Vite
  (`apps/web/vite.config.ts`) reenvía `/api` a `localhost:3000`. También
  mismo origen.
- En el **CI**: no hay `apps/web/.env` (está gitignored), así que la variable
  no existe y el resultado es el mismo: mismo origen.

Por eso no hay `OPTIONS` que responder: un preflight cross-origin daría 405,
y no aplica. Si algún día la SPA pasa a otro origen, el arreglo es **esa**
variable y una política de CORS nueva — no un middleware, que no se puede
desplegar.

---

## 3 · Variables de entorno

### API (`apps/api`, servicio `api`)

| Variable | Para qué | Nota |
|----------|----------|------|
| `CRM_WEB_ORIGIN` | Origen exacto de la SPA | **Sin barra final y sin ruta.** Es HTTPS en producción. Si falta o no es válido, `webOrigin()` lanza: las mutaciones responden **503 `origin_unavailable`** y las lecturas autenticadas **500**. |
| `SUPABASE_URL` | Datos (service role) | Proyecto de Supabase del CRM. |
| `SUPABASE_SECRET_KEY` | service role | Nunca en el navegador. |
| `DATABASE_URL` | Migraciones y scripts | Superusuario de Postgres. |
| `CRM_IDENTITY_DATABASE_URL` | DSN de `crm_auth_runtime` | `postgresql://crm_auth_runtime[.<ref>]:pw@host/db`, **sin query string**. TLS verificado. Si el rol no tiene los privilegios exactos, el login responde 503. |
| `CRM_DATABASE_CA_PEM` | CA del Postgres | PEM completo (una sola variable multilínea). |
| `CRM_PRIVATE_PROVISIONING` | Alta de cuentas | `enabled` solo donde haga falta. |
| `TWILIO_AUTH_TOKEN` | Validación de firmas | Sin ella el webhook responde **503** y no escribe nada. |
| `TWILIO_API_KEY` / `TWILIO_API_SECRET` / `TWILIO_ACCOUNT_SID` / `TWILIO_WHATSAPP_FROM` | Envío saliente | `TWILIO_AUTH_TOKEN` **no** sirve para hablar con la API de Twilio. |
| `WEBHOOK_BASE_URL` | Origen público del webhook | Se valida la firma contra `WEBHOOK_BASE_URL` + ruta + query, nunca contra `request.url`. |
| `CRM_SMTP_HOST` / `CRM_SMTP_USER` / `CRM_SMTP_PASSWORD` / `CRM_MAIL_FROM` | Recuperación de clave | El correo lo manda la API, no Supabase. |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Solo lectura del health | `NEXT_PUBLIC_*` se hornea en el build: en Vercel se define en el build del servicio. |

### Web (`apps/web`, servicio `web`)

| Variable | Para qué | Nota |
|----------|----------|------|
| `VITE_API_BASE_URL` | Base de la API | **Vacía o sin definir.** Es lo que hace que la SPA hable con el mismo origen. |
| `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` | Solo si la SPA los usa | La SPA no habla con Postgres; la clave publicable no da acceso a los datos. |

> Los secretos **nunca** en variables `VITE_*`: todo lo que lleve ese prefijo
> viaja al navegador.

### Production y Preview

Cada entorno tiene su propio juego de variables. **Los previews tienen URL
distinta**, y `CRM_WEB_ORIGIN` se compara **exactamente**: si el preview
publica en `https://crm-git-feature-x-equipo.vercel.app`, hace falta ese
origen en `CRM_WEB_ORIGIN` **de ese preview** para que el login y las
escrituras funcionen allí. Sin él, el login falla (503) y toda mutación
responde 403 `origin_rejected`.

---

## 4 · Smoke sobre la URL pública

Contra la URL **publicada** (no el build local), en este orden:

```bash
ORIGIN='https://<tu-dominio>'

# 1 · la API responde y no se cachea
curl -s -i "$ORIGIN/api/health" | head -3
#    HTTP/2 200 · Cache-Control: private, no-store

# 2 · login con el Origin correcto → 204 + cookie
curl -s -o /dev/null -D - -X POST "$ORIGIN/api/identity/login" \
  -H 'Content-Type: application/json' -H "Origin: $ORIGIN" \
  -d '{"email":"...","password":"..."}' | grep -i set-cookie

# 3 · /api/me con la cookie → 200
curl -s -o /dev/null -w '%{http_code}\n' "$ORIGIN/api/me" -H "Cookie: $COOKIE"

# 4 · mutación con un Origin ajeno → 403 origin_rejected
curl -s -o /dev/null -w '%{http_code}\n' -X PATCH "$ORIGIN/api/me" \
  -H "Cookie: $COOKIE" -H 'Content-Type: application/json' \
  -H 'Origin: https://atacante.example.test' -d '{"display_name":"no"}'

# 5 · webhook sin firma → 403 (por la firma, no por el origen)
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$ORIGIN/api/webhooks/twilio" \
  -H 'Content-Type: application/x-www-form-urlencoded' -d 'MessageSid=SM0&From=%2B5215555555555'

# 6 · ruta inexistente → 404 de la app (NO el NOT_FOUND de la plataforma)
curl -s -o /dev/null -w '%{http_code}\n' "$ORIGIN/api/inexistente"
```

Los seis resultados esperados, en orden: **200 · 204 · 200 · 403 · 403 · 404**.

Si el deploy se rechaza antes de llegar aquí, el mensaje está en la fase
"Deploying outputs": casi siempre es una Edge Function o una prerender dentro
del servicio. La puerta de build lo detecta antes del push.

---

## 5 · Lo que hay que verificar en cada despliegue

```bash
pnpm install
pnpm --filter @crm/api typegen
pnpm typecheck
pnpm test
pnpm lint
pnpm build
pnpm --filter @crm/api exec tsx scripts/assert-no-edge-output.ts
```

Y, contra una instancia efímera con datos sintéticos, la suite de aceptación
(`pnpm --filter @crm/api test:integration`), que incluye el control del guard
de origen (`integration/origin-guard.test.ts`): una mutación desde otro sitio
se rechaza con 403 `origin_rejected` **y no se escribe**.

En Vercel: **Production** y **Preview** con sus propias variables; el
"Deploying outputs" en verde; y el smoke de la sección 4 sobre la URL
publicada.
