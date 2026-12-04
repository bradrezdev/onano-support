# Entorno solo nube

Un solo entorno de CRM: los datos y la identidad viven **solo** en el proyecto Supabase en la nube (`nlhfnryxvpzqynvyiduw`). El stack local de Supabase (Supabase CLI + Docker, `~/supabase-dev/onano-support-dev`, puerto 54322) desaparece: no queda una segunda copia del CRM con sus propias cuentas. Rama: `feature/cloud-only-environment`. Entrega: commits por unidad de trabajo en la rama (push/PR son decisión del dueño). Runner: `pnpm typecheck && pnpm test && pnpm lint && pnpm build` + el job E2E del CI sobre su Supabase efímero.

## Specs

S1 · "Yo todo el tiempo quiero que se trabaje en la versión de la nube." → El entorno de trabajo (desarrollo local) apunta **solo** a Supabase nube. No existe un segundo entorno de CRM con cuentas propias. Aceptación: `apps/api/.env` es la única configuración de ejecución; no queda ningún `.env.stack`; ningún camino del repo apunta a un Postgres local.

S2 · "Elimina la local; esa no debe existir para nada." → Se elimina el stack local: contenedores, volumen, directorio y los `.env.stack` que lo describían. Aceptación: `docker ps` no muestra ningún contenedor `*_onano-support-dev`; `~/supabase-dev/onano-support-dev` no existe; ningún archivo del repo menciona `54322`, `local-env.sh` ni `.env.stack`.

S3 · "Todo se debe manejar en Supabase nube." → Migraciones, scripts SQL, seeds y la API leen y escriben contra el proyecto nube; `public.schema_migrations` junto al repo son la única fuente del esquema. Aceptación: `db:migrate` contra la nube no aplica nada pendiente; `db:query` devuelve filas de la nube.

S4 · (derivada) La puerta `apps/api/scripts/assert-isolated-target.ts` deja de rechazar el proyecto del CRM cuando es el destino pedido explícitamente, y sigue rechazando cualquier otro host; el CI sigue exigiendo destino local (la instancia efímera del runner). Aceptación: la puerta pasa con el DSN de la nube y su `SUPABASE_URL`, rechaza un host desconocido, y el job del CI falla cuando el destino no es local.

S5 · (derivada) El DSN del operador y la CA de Supabase salen del directorio del stack local: viven fuera del repo, en una ruta estable, y la documentación apunta ahí. Aceptación: el directorio del stack local no existe; el DSN del operador existe en su ruta nueva con modo 600; `docs/private-identity.md` y AGENTS.md nombran la ruta nueva.

S6 · (derivada) La herramienta que destruye la base de origen nunca apunta a la nube: la nube nunca se destruye; el ensayo de restauración usa un destino desechable. Aceptación: el ensayo rechaza la nube como origen; el respaldo de la nube es de solo lectura.

S7 · (derivada) La documentación viva (AGENTS.md, README.md, docs/) describe el único entorno. Aceptación: ningún documento vivo afirma que exista un stack local de CRM; cada uno señala al proyecto nube como la única base del CRM.

S8 · (derivada) El CI conserva su Supabase efímero (instancia desechable del runner, datos sintéticos): es el único lugar donde las pruebas pueden crear registros sin tocar la base del CRM. Aceptación: el job E2E sigue levantando la instancia efímera y pasa; ninguna prueba escribe en la nube.

## Tasks

T1 · S2, S5 · inline · preservar las credenciales de nube fuera del repo, destruir el stack local (contenedores, volumen, directorio) y borrar los `.env.stack`.
T2 · S3, S4 · inline · rehacer la puerta de destino aislado para el modelo "solo nube", incluida su invocación en el CI.
T3 · S2, S3, S6 · inline · quitar los scripts que solo servían al stack local y re-apuntar el ensayo de respaldo/restauración para que la nube nunca sea el origen destruido.
T4 · S7 · inline · actualizar AGENTS.md, README.md y docs/ al entorno único.
T5 · S3, S8 · inline · verificar: typecheck, tests, lint, build, puerta de deploy y CI en verde.
T6 · S1 · paso humano (TTY) · resetear la contraseña de la cuenta de la nube con el CLI del operador (la teclea el dueño en una terminal real).

## Log

L1 · 2026-12-03 · "Yo todo el tiempo quiero que se trabaje en la versión de la nube. Elimina la local; esa no debe existir para nada. Todo se debe manejar en Supabase nube."
