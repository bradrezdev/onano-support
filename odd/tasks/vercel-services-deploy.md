# Deploy en Vercel con servicios (api + web)

Objetivo: que el deploy del CRM en Vercel **pase la fase "Deploying outputs"**. Un servicio no puede emitir middleware (la función Edge se rechaza al desplegar), así que el guard de origen deja de vivir en `apps/api/src/middleware.ts` y pasa a la capa de autenticación, que ya es la puerta de todas las rutas; y el `Cache-Control` de `/api/*` pasa de ese middleware a `next.config.ts`.
Rama: `feature/vercel-services-deploy`
Entrega: commits de unidad de trabajo sobre la rama de feature; el push, el PR y el deploy son decisiones del responsable.
Test runner: `pnpm test` · `pnpm typecheck` · `pnpm build` · `pnpm --filter @crm/api exec tsx scripts/assert-no-edge-output.ts` · `pnpm --filter @crm/api test:integration` (base local sintética).

## Specs

- **S1** «El deploy de `main` pasa la fase "Deploying outputs".»
- **S2** «El servicio `api` no emite middleware ni proxy.»
- **S3** «Una mutación con un `Origin` ajeno responde **403 `origin_rejected`**.»
- **S4** «GET y HEAD no dependen del `Origin`.»
- **S5** «Los webhooks de Twilio están exentos del guard de origen y siguen validando la firma.»
- **S6** «Toda ruta `/api/*` responde `Cache-Control: private, no-store`.»
- **S7** «Ninguna ruta `/api/*` queda prerenderizada.»
- **S8** «La SPA y la API comparten origen en producción, en dev y en el CI: no hay CORS.»
- **S9** «Un entorno incompleto falla ruidosamente.»

## Tasks

| ID | S# | Ruta | Estado | Evidencia |
|---|---|---|---|---|
| T1 | S2, S7 | inline | hecho | `apps/api/src/middleware.ts` borrado; `src/deploy-shape.test.ts` + `apps/api/scripts/assert-no-edge-output.ts` + paso de CI (commit `09ea5a7`). Build real: `middleware-manifest.json` con `middleware: {}` y **sin** `.next/server/edge` |
| T2 | S3, S4, S5 | inline | hecho | `apps/api/src/lib/origin-guard.ts` (puro) aplicado en `requireUser`; `origin-guard.test.ts` + `auth.test.ts` (commits `45a2f4c`, `88d4fb2`) |
| T3 | S6 | inline | hecho | `apps/api/next.config.ts` → `headers()` con `private, no-store` en `/api/:path*`; comprobado en vivo: `GET /api/health` → `Cache-Control: private, no-store` |
| T4 | S8 | inline | hecho | `scripts/dev/local-env.sh` emite `VITE_API_BASE_URL` vacío; proxy de Vite ya existente; SPA same-origin |
| T5 | S9 | inline | hecho | `CRM_WEB_ORIGIN` ausente/inválido → **503 `origin_unavailable`** en mutación y error ruidoso en lectura; con prueba |
| T6 | S3, S4 | inline | hecho | `apps/api/integration/origin-guard.test.ts` (6 casos) + puerta obligatoria en `count-access-controls.mjs` (commit `3615710`); suite de aceptación completa **59/59** contra el stack local |
| T7 | S1 | **pendiente** | **bloqueado** | el smoke local pasó (200 · 204 · 200 · 403 · 403 · 404), pero el smoke **sobre la URL pública** necesita el preview de Vercel: push y deploy son decisiones del responsable |
| T8 | S1, S8 | hecho | `docs/despliegue-vercel.md` (restricciones de services, env, smoke, cómo probar que la puerta se pone roja) |
| T9 | S1 | hecho | `AGENTS.md` (3 invariantes nuevos), `CLAUDE.md:24` y `README.md:566` corregidos |

## Log

- **L1** (2026-12-03) «Vamos a ir por el plan A, por favor.» — plan A = servicios de Vercel + borrar el middleware (NO crear `proxy.ts`).
- **L2** (2026-12-03) Diagnóstico verificado por quienidhizo el plan: el build pasa y el deploy se rechaza por una sola cosa — `apps/api/src/middleware.ts` emite una Edge Function `_middleware` y el servicio `api` vive dentro de `services`. Evidencia: Vercel Build Output API → Services → Constraints: «Middleware is not supported inside a service» y «The Edge runtime is not supported inside a service. A service that emits a Function with Edge Runtime is rejected at deploy.»; `vercel/vercel#16915` (abierto): en services el `proxy.ts` nunca se ejecuta y las prerender functions devuelven `NOT_FOUND` de plataforma; local: `apps/api/.next/server/middleware-manifest.json` → `entrypoint server/edge/chunks/…`, `matcher /api/:path*`; Next 16.4.6 (`dist/docs/…/proxy.md`): proxy corre en Node por defecto y el runtime no es configurable.
- **L3** (2026-12-03) `middleware.ts → proxy.ts` NO es la solución: o vuelve a fallar el deploy, o despliega un control de seguridad que nunca corre. «Un guard de origen que no se ejecuta es peor que no tener guard.»
- **L4** (2026-12-03) Lo que el middleware hacía y dónde vive ya cada cosa: (a) rechazar mutación con `Origin` ajeno → ya existe en `apps/api/src/lib/auth.ts:37` (`getCurrentUser` → 401) y `apps/api/src/app/api/identity/[action]/route.ts:37` (403 `origin_rejected`); las 42 rutas que llaman `require*` pasan `request`; ninguna usa `getCurrentUser` directo. Sin auth: health (solo GET), los 2 webhooks Twilio (POST, exentos por diseño + firma) e identity (guard propio). (b) CORS + preflight → innecesario: en services la SPA y la API comparten dominio (`vercel.json` reescribe `/api/*` → `api`, resto → `web`) y `apps/web/src/lib/api.ts` usa `VITE_API_BASE_URL ?? ''` → mismo origen; el proxy de Vite ya existe (`apps/web/vite.config.ts`) y el CI ya corre sin esa variable (`apps/web/.env` está gitignored). (c) `Cache-Control: private, no-store` en `/api/*` → se reemplaza con `headers()` en `apps/api/next.config.ts`.
- **L5** (2026-12-03) Diferencia observable a corregir: la mutación cross-origin pasa de 403 `origin_rejected` a 401. Se restaura con un guard explícito en la capa de auth (una sola puerta, testeable).
- **L6** (2026-12-03) Riesgos aceptados por el plan: R1 services + prerender functions (#16915) — la api prerenderiza `/` y `/_not-found`, inalcanzables por los rewrites; se comprueba en el preview. R2 `CRM_WEB_ORIGIN` mal o ausente en Vercel → `webOrigin()` lanza → 500 en toda ruta autenticada; los previews tienen URL distinta (decisión aparte, toca `policy.ts` y sus pruebas). R3 `identityPool` exige DSN `postgresql://crm_auth_runtime[.<ref>]:pw@host/db` sin query string, TLS verificado y el rol con privilegios exactos en la base en la nube; si no, login = 503. R4 sin CORS, cualquier entorno con la SPA en otro origen se rompe (dev local si no se vacía la variable). R5 sin OPTIONS, el preflight cross-origin da 405 (irrelevante same-origin; queda documentado).
- **L7** (2026-12-03) Plan B descartado por decisión del responsable: sacar `api` de `services` → proyecto Vercel propio (root `apps/api`) con web en otro proyecto y dominios del mismo sitio (`app.`/`api.`), porque la cookie es `__Host-` + `SameSite=Strict`. «Más infra, cero riesgo de código.»
- **L8** (2026-12-03) **El `.env` de la API gana sobre el entorno de la shell**: `apps/api/.env` (nube) se carga al arrancar Next y pisa lo exportado con `set -a; . apps/api/.env.stack; set +a`. Para trabajar contra el stack local hay que apartar el `.env` real; el script de smoke lo hace y lo restaura siempre.
- **L9** (2026-12-03) **La puerta se puso roja de verdad**: con el `middleware.ts` viejo restaurado, `pnpm --filter @crm/api build` + `assert:deploy-shape` → **exit 1** con «El build emitió una función Edge para "/"». Sin él → exit 0. La puerta es la que habría puesto el deploy rojo antes del push.
- **L10** (2026-12-03) Smoke contra el **stack local** (datos sintéticos, `next start` con `CRM_WEB_ORIGIN=https://crm.local.test`): `health` 200 con `Cache-Control: private, no-store` · `login` 204 + cookie · `/api/me` 200 · mutación con Origin ajeno **403 `origin_rejected`** · mutación sin Origin 403 · GET con Origin ajeno 200 · webhook sin firma 403 · `/api/inexistente` 404. Y el nombre del perfil **no** se escribió.
- **L11** (2026-12-03) **Revisión nativa (RDD)**: el assessment marcó `high_risk` (hot path `apps/api/src/lib/auth.ts`). Con consentimiento del responsable corrieron los lentes de legibilidad y fiabilidad; el lente de **riesgo** no pudo arrancar (el modelo configurado `opencode-go/deepseek-v4-pro` está alojado fuera de Europa/EE.UU. y la cuenta lo rechaza por su región de privacidad). Lo que dijeron los otros dos, corregido en `88d4fb2`: (a) la `request` pasó a ser **obligatoria** en los cuatro guards —sin ella el guard no sabe el método y la mutación se quedaba sin control **en silencio**—; (b) `needsOrigin()` decide en un solo sitio (se acabo la duplicación); (c) la ruta **503 `origin_unavailable`** (entorno incompleto) no tenía prueba: ahora la tiene, y se comprobó que una lectura **no** falla en silencio (revienta con «Missing CRM_WEB_ORIGIN»); (d) el porque del cambio vive en un solo sitio.
- **L12** (2026-12-03) El lente de fiabilidad señaló que el middleware viejo cubría **todas** las rutas `/api/*` por su `matcher` y el guard nuevo solo pasa por `requireUser`. Comprobado y fijado: las únicas rutas que mutan sin `require*` son los **2 webhooks de Twilio** (exentos: los protege la firma) y las rutas de **identidad** (guard propio) — y ahora hay una prueba estructural que lo verifica y nombra las exentas una por una.
- **L13** (2026-12-03) Comprobado que **la API es dinámica**: el build marca las 46 rutas `/api/*` como `ƒ (Dynamic)` y `prerender-manifest.json` solo trae `/`, `/_global-error`, `/_not-found` y `/favicon.ico`.
- **L14** (2026-12-03) La suite de aceptación completa contra el stack local: **59/59** (32 autorización de conversaciones + 8 recepción de WhatsApp + 9 protección de perfiles + 4 incidencias + **6 guard de origen**), 0 omitidos; la puerta `count-access-controls.mjs` los exige a los tres suites y sale en verde.
- **L15** (2026-12-03) **Pendiente del responsable**: el push, el PR y el deploy (con sus variables de Production y Preview). Hasta ahí, T7 (smoke sobre la URL pública) sigue pendiente.
