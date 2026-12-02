# CI verde tras el corte de identidad — Feature Document

**Objective**: Dejar el CI del CRM en verde después del corte de identidad privada. Hoy el PR #4 falla en los cuatro jobs, y dos de esas fallas son **deriva entre el repo y la base real**: el cambio de la FK de `public.profiles` existe en la nube pero **no existe en ninguna migración del repo**, así que toda instancia construida desde el repo (CI, stack local) nace con el esquema equivocado.
**Branch**: `feature/password-recovery` (la rama del PR #4, donde vive la regresión)
**Delivery strategy**: `ask-on-risk` — el cambio va en unidades de trabajo sobre la rama del PR abierto; la estrategia de PR en cadena se decide cuando el usuario pida publicar.
**Test runner**: `pnpm --filter @crm/api typecheck` + `pnpm test` + `pnpm lint` + `pnpm build`; `pnpm --filter @crm/api db:migrate` contra el stack local desechable para probar el esquema.
**Estado**: **CERRADA — CI en verde.** Los cuatro checks del PR #4 pasan: `install + typegen + typecheck + test + lint + build`, `E2E autenticado (instancia efímera) + E1`, `Identidad privada (HTTP, SMTP TLS, GoTrue detenido)` y `Respaldo desde disco con origen desconectado` (run `46960331887` y `46956661827`, commit `027713b`). Queda una decisión de producto pendiente para el usuario (el throttle de login y la rama `enroll` del operador), que no bloquea el CI.

---

## Specs

> Numeradas desde el pedido. Las comillas son textuales.

- **S1** "El esquema que protege a la base vive FUERA de la base: `supabase/migrations/*.sql` en el repo." — la FK de `public.profiles.id` debe apuntar a `crm_identity.users(id)` en **todo** entorno construido desde el repo (CI, stack local, nube), con el nombre `crm_profiles_identity_fk` y `ON DELETE RESTRICT`. Hoy solo la nube la tiene, porque el corte se aplicó a mano con `supabase/operator/private-profile-cutover.sql`.
- **S2** "El build no puede depender de credenciales de base de datos." — `pnpm build` debe terminar en verde **sin** `SUPABASE_URL` ni `SUPABASE_SECRET_KEY`. Hoy el build de CI truena en `Error occurred prerendering page "/api/audit"`.
- **S3** "`/api/health` es un smoke check de petición, no una página." — se evalúa en tiempo de petición: su `time` no puede quedar congelado en el build ni su código de estado horneado.
- **S4** "Siembra datos SINTÉTICOS en la instancia efímera" — `scripts/seed-synthetic.ts` debe completar en una instancia efímera construida desde las migraciones del repo. Hoy muere con `insert or update on table "profiles" violates foreign key constraint "profiles_id_fkey"`.
- **S5** "Un control omitido es un control PENDIENTE, y un control PENDIENTE no puede pasar en verde." — el job de identidad privada debe distinguir una falla de código de una falla de infraestructura (límite de tiradas de Docker Hub) y reintentar en vez de morir.
- **S6** "si el ledger y el repo discrepan, el repo manda." — la deriva conocida (`20251026000000_saved_ticket_views.sql`, aplicada en la nube y ausente del repo) queda documentada y el repo la describe.
- **S7** "El CRM autentica solo contra `crm_identity.users`." — las suites de integración crean sus cuentas por el camino de la identidad privada (`POST /api/users`), no por el cliente de Supabase, que ya no inscribe nada.
- **S8** "Acotar la memoria nativa" — el hash argon2 tiene dos verificaciones concurrentes por proceso; las suites de integración se serializan para no perder una carrera que no es un defecto del CRM.
- **S9** "Un respaldo publico sin la identidad no se puede aplicar." — el ensayo de restauracion aplica el esquema privado (DDL, sin filas) en la base de prueba antes del volcado publico.

---

## Tasks

> Ruta: `inline` = lo escribe el padre (ODD por defecto); `delegated` solo con una razón nombrada del Writer trigger (aquí no aplica: una sola unidad de comportamiento, ~100 líneas cambiadas).

### T1 — Migración que re-apunta la FK de identidad (S1)
**Status**: done — commit `91bef91`
**Route**: inline
**Spec**: S1
**Risk**: 1 (toca el esquema: una FK que gobierna quién puede ser perfil). Mitigación: la migración es idempotente y no-op en la nube, y el runner de migraciones es honesto (una migración que revierte queda PENDIENTE, no se registra).
**Notes**: `20261202000000_private_profiles_identity_fk.sql` suelta la FK a `auth.users` buscándola **por referencia** (no por nombre), verifica que no haya perfiles sin identidad (si los hay, dice cuántos y por qué) y agrega `crm_profiles_identity_fk … ON DELETE RESTRICT`. Probado contra el stack local: se simuló el estado de una instancia nueva (`profiles_id_fkey` → `auth.users`) y la migración lo convirtió en la FK correcta y **validada**. En la nube es no-op: la constraint ya se llama `crm_profiles_identity_fk`.

### T2 — El build no necesita credenciales de base de datos (S2, S3)
**Status**: done — commit `ae8f506`
**Route**: inline
**Spec**: S2, S3
**Risk**: 3 (toca un contrato que otros consumen: el guard de sesión). Mitigación: el cambio mueve la creación del cliente, no la lógica de sesión; prueba RED→GREEN que fija que una petición sin cookie no crea cliente ni truena.
**Notes**: `getCurrentUser()` crea el cliente de Supabase **después** de la comprobación de sesión (`apps/api/src/lib/auth.ts`), y `/api/health` llama `connection()` para no quedar prerenderizado. RED reproducido: sin el fix, `pnpm build` sin `.env` falla con `Error occurred prerendering page "/api/audit"` — el error exacto del CI. GREEN: el mismo build sin `.env` sale con código 0 y las 46 rutas quedan `ƒ (Dynamic)`. Prueba nueva: `apps/api/src/lib/auth.test.ts` (4 casos).

### T3 — El seed sintético sobrevive al corte (S4)
**Status**: done — commit `91bef91`
**Spec**: S4
**Risk**: none
**Notes**: no hizo falta tocar el seed: el fallo era de esquema (`profiles_id_fkey` → `auth.users`, la tabla que el corte dejó vacía). Con T1 el seed corre limpio contra el stack del repo. La segunda BK ya viene correcta por construcción (`crm_identity.users` primero, perfil después, en una transacción).

### T4 — El job de identidad privada distingue código de infraestructura (S5)
**Status**: done — commit `84a4223`
**Route**: inline
**Spec**: S5
**Risk**: 5 (toca CI: el gate puede quedarse verde por un reintento). Mitigación: el reintento solo aplica al arranque de la instancia efímera y a la descarga de imágenes; los controles siguen siendo obligatorios y ningún otro error se reintenta.
**Notes**: `scripts/ci/start-supabase-retry.sh` (nuevo, usado por `ci.yml` y `backup-restore.yml`) y `scripts/ci/private-identity/run.sh` reintentan **solo** ante un límite del registro (`Data limit exceeded`, `toomanyrequests`, `429`), con espera creciente (15 s → ×2, hasta 6 intentos). Cualquier otro error se propaga de inmediato: un fallo real no se reintenta.

### T5 — Documentación y deriva declarada (S6)
**Status**: done — commit de documentación (este mismo)
**Route**: inline
**Spec**: S6
**Risk**: none
**Notes**: `20251026000000_saved_ticket_views.sql` vuelve al repo (la nube la tenía aplicada, el repo no la describía; 0 filas, ningún código la usa). README y AGENTS.md llevan la regla: **el repo es la fuente de verdad del esquema**, y un cambio aplicado a mano a la base alojada tiene que aterrizar como migración.

### T6 — Las suites de integración usan el camino de identidad privada (S7, S8)
**Status**: done — commit `f8f0bcb`
**Route**: inline
**Spec**: S7, S8
**Risk**: 3 (toca el contrato de alta de cuentas, que es el que las suites ejercitan). Mitigación: la suite sigue comprobando lo mismo (un agente ajeno sin acceso); lo que cambia es el camino del alta.
**Notes**: dos fallas que el CI escondía detrás del seed. (a) Las cuentas de la suite se creaban con `auth.admin.createUser`: ese camino ya no inscribe nada, así que el login del outsider daba 401. Ahora van por `POST /api/users`, con correo único por corrida (el CRM no tiene baja de cuenta). (b) El hash argon2 está limitado a **dos verificaciones concurrentes** por proceso (`HashBusy` → 429); las cuatro suites hacían login a la vez y la tercera se comía el 429. Las suites se serializan (`fileParallelism: false`): comparten base y datos sintéticos. De paso, la suite que hace mutaciones ya manda el `Origin` que la API exige.

### T7 — El respaldo público se aplica sobre el esquema privado (S9)
**Status**: done — commit `03fc812`
**Route**: inline
**Spec**: S9
**Risk**: 1 (toca el esquema que el ensayo restaura). Mitigación: solo viaja DDL (`pg_dump --schema-only`); ningún verificador sale de ahí.
**Notes**: desde la FK nueva, `public.profiles` lleva un disparador que llama a `crm_identity.revoke_on_deactivation()`, y el volcado público es solo de `public` → al aplicarlo en una base limpia el disparador no encontraba su función. La base de prueba recibe ahora el esquema privado antes del volcado, y el orden de pasos se corrige (estado limpio → migraciones → volcado).

### T8 — La suite E1 mide autorización, no la configuración de Twilio (S8)
**Status**: done — commits `3a0195c`, `f3696d9`
**Route**: inline
**Spec**: S8
**Risk**: 3 (toca el contrato de autorización de conversaciones, que es el que la suite ejercita). Mitigación: la garantía sigue en el SQL (`append_outbound_message` valida con el chat bloqueado, en la misma transacción del INSERT); la pre-comprobación es la UX, no la puerta.
**Notes**: el envío saliente respondía 503 a todo el mundo cuando Twilio no está configurado, y 409 `window_closed` a los chats sin mensaje reciente. Eso hacía que un agente que **no** es el titular recibiera un 503 o un 409 de ventana en vez de un 409 `assignment_changed`: el control de seguridad dejaba de probar lo que dice probar. Ahora la asignación se comprueba **primero**, y es una lectura. La ventana es un requisito de entrega, no de escritura. En la suite, el camino feliz se ejercita **en proceso**, contra la base real, con el cliente de Twilio simulado: el CI no tiene credenciales de Twilio (ni debería: una prueba no manda mensajes a un cliente).

### T9 — El respaldo es autocontenido y el ensayo se puede repetir (S9)
**Status**: done — commit `0216cfb`
**Route**: inline
**Spec**: S9
**Risk**: 1 (toca el esquema que el ensayo restaura). Mitigación: el esquema privado viaja solo como DDL; las filas de identidad que la clave foránea necesita son **sintéticas** (valores que cumplen las restricciones de la tabla y no autentican a nadie); la identidad real sigue en `backup-private-identity.sh`.
**Notes**: el esquema privado viaja en **dos** archivos porque las dependencias van en círculo: el volcado de `public` necesita una *función* de `crm_identity` (la del disparador de `public.profiles`) y la vista `crm_identity.active_profiles` necesita la *tabla* `public.profiles`. Orden: esquema privado → volcado de `public` → vista. Además, el ensayo ahora (a) deja el destino como una instancia nueva (los roles son de *cluster* y sobrevivían al `drop schema`: sin eliminarlos la migración que los crea falla y el ensayo no se puede repetir), y (b) prepara el **runtime de identidad privada** del destino (certificado TLS + login dedicado `crm_auth_runtime`): sin eso `/api/me` responde 401 y la restauración no prueba que en la copia se puede entrar. El creador del respaldo ya no borra la cuenta de muestra (la FK `RESTRICT` lo impede): la **reusa**. Verificado en local contra el stack de la máquina: restaura, verifica y se repite.

### T10 — La suite E2E entra una vez y reutiliza la sesión (S8)
**Status**: done — commit `e9197dc`
**Route**: inline
**Spec**: S8
**Risk**: none (solo la suite de Playwright; el límite de la API no se toca).
**Notes**: desde el corte de identidad, la API limita los intentos de login por correo (**8 cada 15 minutos**; el throttle cuenta TODOS los intentos, también los exitosos). La suite hacía login en cada prueba (18 con el mismo correo) y se comía el límite: 5 pruebas en rojo con 429 en el log — fallaban por el límite, no por la app. Ahora el login es **una vez por worker** y la sesión se reutiliza (es lo que hace un navegador de verdad: guarda la cookie). La API no se cambió: el límite es un control de fuerza bruta y relajarlo para que las pruebas pasen sería cambiar la seguridad por el test.

---

## Log

- **L1** (2026-12-02) El usuario pidió: "Configurar correctamente Twilio para el CRM de WhatsApp: número +12058946147 ya comprado" y "Trabajar en loop hasta lograr una conexión funcional; pedirle al usuario lo que requiere su acción y continuar cuando termine." Al revisar el CI del PR #4 (abierto el 30-nov) se encuentra rojo en los cuatro jobs; investigar esa falla es parte de poder entregar.
- **L2** (2026-12-02) Diagnóstico de los cuatro jobs del run `46342104604`:
  - `install + typegen + typecheck + test + lint + build` → `Error occurred prerendering page "/api/audit"` (S2).
  - `E2E autenticado (instancia efímera) + E1` → `insert or update on table "profiles" violates foreign key constraint "profiles_id_fkey"` (S1/S4).
  - `Respaldo desde disco con origen desconectado` → el mismo fallo de seed (S1/S4).
  - `Identidad privada (HTTP, SMTP TLS, GoTrue detenido)` → `Error response from daemon: error from registry: Data limit exceeded` (S5).
  - El PR #3 estaba **verde**: las cuatro regresiones son del corte de identidad.
- **L3** (2026-12-02) Causa raíz del S1: el corte de la FK se aplicó a la nube con `supabase/operator/private-profile-cutover.sql` (un script MANUAL ONLY) y **no** quedó como migración. En la nube la FK se llama `crm_profiles_identity_fk`; en el repo la que crea `20251018000000_consolidated_initial.sql` se llama `profiles_id_fkey` y apunta a `auth.users(id)`. La deriva es real: `comm` del ledger contra el repo muestra `20251026000000_saved_ticket_views.sql` aplicada en la nube y ausente del repo (S6).
- **L4** (2026-12-02) Causa raíz del S2: con `cacheComponents: true`, los GET Route Handlers se prerenderizan en build si no tocan datos de runtime. `getCurrentUser()` crea el cliente de Supabase **antes** de leer la cookie, así que en CI (sin env) truena antes de llegar a `request.headers`, que es lo que detiene el prerender. El build local pasaba porque `.env` sí tiene las credenciales.

- **L5** (2026-12-02) Verificación local contra el stack desechable (`~/supabase-dev/onano-support-dev`): se simuló el estado de una instancia nueva (`profiles_id_fkey` → `auth.users`) y la migración lo convirtió en `crm_profiles_identity_fk` **validada**; el seed sintético corrió limpio. El build sin `.env` pasó de `Error occurred prerendering page "/api/audit"` (código 1) a código 0 con las 46 rutas en `ƒ (Dynamic)`.
- **L6** (2026-12-02) La deriva del ledger queda cerrada: `20251026000000_saved_ticket_views.sql` vuelve al repo y las dos migraciones nuevas quedan registradas en el stack local (32 entradas).
- **L7** (2026-12-02) Los commits se apilan en `feature/password-recovery` (la rama del PR #4) y no en una rama aparte: el usuario pidió **un PR**, no una cadena. La rama `feature/twilio-outbound` era un duplicado de los mismos commits y queda eliminada.
- **L8** (2026-12-02) Cada falla que se destapa tapaba la siguiente. Orden real de los hallazgos: (1) el build se caía prerenderizando `/api/audit`; (2) el seed moría con la FK vieja; (3) el job de identidad privada moría con el PEM multilínea en `$GITHUB_ENV`; (4) el mismo job moría porque el fixture creaba el perfil antes que la identidad; (5) la suite E1 daba 401 al outsider (creado por el camino viejo de Supabase) y 429 al admin (dos hashes argon2 concurrentes, límite de dos por proceso); (6) el respaldo no se aplicaba porque el volcado de `public` lleva un disparador que llama a `crm_identity`.
- **L10** (2026-12-02) Con el build arreglado aparecieron las fallas que estaban tapadas: (a) seis pruebas de la suite E1 fallaban porque el envío saliente contestaba 503/409 de ventana antes que el error de autorización; (b) el ensayo del respaldo se caía al aplicar el esquema privado (dependencia circular entre los dos volcados); (c) el ensayo no podía repetirse sobre la misma instancia (roles de cluster); (d) `/api/me` respondía 401 en la copia restaurada (falta el runtime de identidad privada). Los cuatro son del corte de identidad: el CI del respaldo llevaba verde desde antes de ese corte y el job solo se rompía en el paso que el corte tocó.
- **L11** (2026-12-02) `messages.twilio_sid` es UNIQUE: el mock de la suite E1 reutilizaba el mismo `sid` en los dos envíos en proceso, y la segunda escritura fallaba por la base, no por el comportamiento del envío. Cada envío tiene ahora su propio `sid`. Y el registro del `MessageSid` va separado del envío: un mensaje que **sí salió** nunca se marca como `failed` (eso sería mentir: el agente lo mandaría otra vez y el cliente recibiría el doble).
- **L12** (2026-12-02) La verificación del ensayo se hizo **local**, contra el stack de la máquina (`~/supabase-dev/onano-support-dev` como origen y `onano-support-restore` como destino): el respaldo se restaura, se verifica (login, keyring, relación cuenta-chat, historial, bytes del adjunto) y el ensayo se repite sin fallar. El contrato estático del ensayo se ajustó en un punto: ahora el ensayo **sí** toca el contenedor del DESTINO (para instalar el certificado TLS del Postgres), y lo que la prueba sigue prohibiendo es hablar con el ORIGEN.
- **L13** (2026-12-02) El E2E (Playwright) era la última falla: 13 pruebas pasaban y 5 morían con `page.waitForURL` en timeout. La causa no era la app: la API responde **429** porque el throttle de identidad admite 8 intentos de login por correo cada 15 minutos y la suite entraba 18 veces con el mismo correo. Ojo con el detalle: el throttle cuenta los intentos **exitosos** también, así que un administrador real que entra 9 veces en 15 minutos se queda fuera. Es el control como está diseñado; si molesta en producción, la decisión es de producto (contar solo los fallos, o subir el límite), no del CI.
- **L14** (2026-12-02) Hallazgo de diseño (NO arreglado en esta feature, para decisión del usuario): con `profiles.id → crm_identity.users(id)`, la rama `enroll` de `crm_identity.operator_password` queda **imposible**: exige un perfil que exista (lee el correo de `auth.users`) y el perfil ya no puede existir sin la identidad. Es el camino de migración desde Supabase Auth, y hoy ya no tiene uso en la nube (`auth.users` está vacío) ni en una instancia nueva. Consecuencia: **una instancia nueva no tiene camino de arranque por el operador** — la primera cuenta la crea el fixture con superusuario o un admin existente vía `create_account`. La salida possible: una función aditiva `crm_identity.enroll_account(id, email, hash, name, role)` para `crm_enrollment_operator` que cree identidad y perfil en una transacción.
