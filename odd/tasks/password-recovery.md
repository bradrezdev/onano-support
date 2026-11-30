# Recuperación de contraseña — Feature Document

**Objective**: Página de recuperación de contraseña enlazada desde el login, construida con la guía `modern-web-guidance`, con los dos momentos del flujo (pedir el enlace y cambiar la contraseña) en una sola ruta.
**Branch**: `feature/password-recovery` (desde `feature/conversation-detail-panel` en `31f50bc`)
**Delivery strategy**: `ask-on-risk` — el cambio va en una unidad de trabajo; la estrategia de PR en cadena se decide cuando el usuario pida el PR.
**Test runner**: `pnpm --filter @crm/web typecheck` + `pnpm --filter @crm/web test` + `pnpm lint` + `pnpm build`; stack local de Supabase para la prueba de punta a punta.

---

## Specs

> Numeradas desde la petición del usuario. Las comillas son textuales.

- **S1** "crear una página de restauración de contraseña" — la página vive en `/recuperar-clave` (`apps/web/src/pages/PasswordResetPage.tsx`).
- **S2** "enlazada desde la página de login" — el login ofrece «¿Olvidaste tu contraseña?» con `<Link to="/recuperar-clave">`.
- **S3** "usar la skill `modern-web-guidance`" — la página sigue las guías `forms`, `autofill-sign-in-form` y `validate-input-after-interaction` de esa skill.
- **S4** (reescrito 2026-11-29) El correo de recuperación lo manda **la API del CRM**, no Supabase: la página llama `POST /api/identity/forgot` y `POST /api/identity/reset`. El enlace trae el token de un solo uso en el fragmento (`#reset=…`), se borra de la URL al leerlo y la API lo consume una sola vez.
- **S5** "La respuesta es la misma exista o no la cuenta" (invariante del proyecto): la pantalla de confirmación no dice si el correo existe. **El mismo texto aparece aunque el envío falle**: el servidor solo intenta mandar el correo si la cuenta existe, así que el error de envío sería un oráculo de existencia (queda en la consola del navegador).
- **S6** La validación del campo se muestra **cuando el operador ya interactuó con el campo** (o al intentar enviar), nunca mientras escribe; el foco va al campo que falla.
- **S7** (2026-11-29) La contraseña del CRM cumple **10–50 caracteres** con al menos una mayúscula, una minúscula, un número y un símbolo; la regla vive en `passwordProblem()` y la comparten la API, la SPA y el CLI del operador.

> **Derivado de la guía, no del usuario** (supuestos explícitos): la página valida en el cliente con `noValidate` (el mensaje del navegador no es legible con lector de pantalla y no mueve el foco); el campo de correo lleva `autocomplete="username"` y el de la contraseña `autocomplete="new-password"`, como manda `autofill-sign-in-form`.

---

## Tasks

> Ruta: `inline` = lo escribe el padre (ODD por defecto); `delegated` solo con una razón nombrada del Writer trigger (aquí no aplica: una sola unidad de comportamiento).

### T1 — Página de recuperación + enlace desde el login (S1, S2, S3, S4, S5, S6)
**Status**: done — commit `5467e31`
**Route**: inline
**Spec**: S1, S2, S3, S4, S5, S6
**Risk**: 2 (toca el acceso a la sesión: el enlace de recuperación establece una sesión y la página cambia la contraseña de esa sesión)
**Notes**: `PasswordResetPage.tsx` con tres momentos visibles (`request`, `sent`, `new-password`) y una confirmación (`done`). La ruta se registra en `router.tsx`. Las pruebas (`PasswordResetPage.test.tsx`, 12 casos) fijan el contrato: el enlace se pide con el correo, la validación solo después de interactuar, la respuesta uniforme, el error de envío sin confirmación falsa, la sesión de recuperación ausente no cambia nada, la clave corta se rechaza en el campo, y el login enlaza a la página.

### T2 — Documentación (S4, S5)
**Status**: done — commit `5467e31`
**Route**: inline
**Spec**: S4, S5
**Risk**: none (solo documentación)
**Notes**: sección de recuperación en `README.md` (incluye el comando `admin/generate_link` para probar el flujo sin SMTP), dos invariantes en `AGENTS.md` y los requisitos RC1-RC3 en `PRODUCT_SPEC.md`.

---

## Log

### L1 — Petición del usuario (2026-11-28)
> "usar la skill `modern-web-guidance` para crear una página de restauración de contraseña enlazada desde la página de login"

### L2 — El stack local no tiene SMTP (2026-11-28)

La llamada `POST /auth/v1/recover` responde `500 unexpected_failure` con `Error sending recovery email`: el stack local no tenía el catcher de correo (el servicio `mailpit` estaba excluido del arranque). La página NO inventa una confirmación — muestra el error real («No se pudo enviar el correo. Intenta más tarde.») y deja claro en el README que **sin SMTP el enlace no sale**.

> **Corregido en L6.** Mostrar ese error en la pantalla convertía la página en un enumerador de cuentas: el servidor solo intenta mandar el correo si la cuenta existe, así que el error distingue «esta cuenta existe» de «esta cuenta no». La respuesta ahora es la misma en todos los casos.

Para ejercitar el flujo completo se usa `POST /auth/v1/admin/generate_link` con `type=recovery`, que devuelve un `action_link` sin enviar correo. Ese enlace devuelve los tokens en el hash (`#access_token=…&type=recovery`), que es exactamente lo que la página espera.

### L3 — Verificación en el navegador (2026-11-28)

Stack local, sesión real, Playwright:

| Control | Resultado |
|---|---|
| El login ofrece el camino | `/recuperar-clave` |
| Correo inválido | El error se explica en la pantalla y el foco queda en el campo |
| Envío sin SMTP | Alerta visible: «No se pudo enviar el correo. Intenta más tarde.» |
| Enlace de recuperación | El formulario de la contraseña nueva aparece |
| Guardar la clave nueva | «Contraseña cambiada» |
| Entrar con la clave nueva | Entra a `/inbox` |

La contraseña del usuario sintético se restauró a su valor original (`E2E-sintetico-9931`) después de la prueba.

### L4 — Comandos de verificación

```
pnpm --filter @crm/web typecheck   # limpio
pnpm --filter @crm/web test        # 99 casos en verde (12 nuevos)
pnpm --filter @crm/web lint        # 24 warnings (la línea base), 0 errores
pnpm typecheck && pnpm test && pnpm lint && pnpm build   # verde
```

### L5 — Evaluación nativa (RDD)

`gentle-ai review assess --cwd . --agent opencode --base-ref 31f50bc --committed-only --json` → **medium**, `review_due: false` (`under_budget`). No se abrió revisión nativa: la evaluación nativa es la que decide y esta candidata no está aún en la ventana de revisión.

Riesgo de la unidad (por línea): **2** — el enlace de recuperación establece una sesión y la página cambia la contraseña de esa sesión. Por eso esta unidad lleva verificador independiente además de sus propias comprobaciones.

### L6 — Verificación independiente: oráculo de enumeración (2026-11-28)

El verificador independiente (riesgo 2: la página toca la sesión) encontró un **blocker** contra S5:

| Comprobación | Observado |
|---|---|
| `POST /auth/v1/recover` con una cuenta existente | `500 unexpected_failure` («Error sending recovery email») |
| `POST /auth/v1/recover` con un correo inexistente | `200 {}` |
| La pantalla | Existente → alerta de error; inexistente → «Revisa tu correo» |

El servidor solo intenta mandar el correo **si la cuenta existe**, así que un error de envío solo ocurre con cuentas reales: la diferencia entre «alertó» y «confirmó» era un oráculo de existencia, de un intento por consulta.

**Corrección (un solo lote):** `resetPasswordForEmail` responde lo mismo en todos los casos —éxito, error o excepción—. El error real va a `console.warn` (consola del desarrollador). El texto único se cambió por uno que además ofrece salida: «Si no te llega en unos minutos, escríbenos y lo vemos».

En el mismo lote se corrigió el **advisory** del primer clic de ratón tragado: el mensaje del error ahora vive siempre en la página y reserva su alto (`min-h-5`), así que al aparecer no mueve el layout y el `mouseup` sigue cayendo en el botón. Y se alineó la página con la guía: una sola región viva (`aria-live="polite"`) anuncia el error que aparece, medio segundo después para no hablar encima del campo que recibe el foco.

**Pruebas nuevas:** la respuesta uniforme aunque el envío falle, el mensaje del error siempre en la página, el anuncio en la región viva, y la higiene de la contraseña (nunca se escribe en el almacenamiento del navegador).

### L7 — Recheck del lote de corrección (2026-11-28)

Mismo verificador, recheck acotado al blocker y al advisory (no es una revisión nueva):

| Punto | Resultado | Evidencia |
|---|---|---|
| Blocker S5 (oráculo de enumeración) | **CERRADO** | Existente, inexistente y excepción (fetch abortado): texto renderizado **idéntico**, **0** `[role="alert"]`, el error real solo en `console.warn` (`[auth] no se pudo pedir el enlace…`) |
| Advisory (primer clic tragado) | **CERRADO** | Un solo clic con el campo enfocado e inválido → `SUBMIT` en el **primer** clic, foco de vuelta en `#reset-email`, 0 llamadas a `/auth/v1/recover` |
| Nada roto | OK | web 102/102, typecheck limpio, flujo real completo y login con la clave nueva (HTTP 200) |
| Región `aria-live="polite"` | OK | Tras el blur anuncia «Correo: …» a los ~500 ms; al corregir el correo queda vacía |

Observación (no blocker, fuera del criterio): el botón todavía se desplaza ~20 px cuando el error ocupa dos líneas — el desplazamiento es menor que el alto del botón y el clic no se pierde, pero el layout no queda inmóvil en sentido estricto.

### L8 — Pronóstico de entrega

La rama `feature/password-recovery` suma **914 líneas** (913 agregadas + 1 borrada) sobre `31f50bc`, por encima del presupuesto de ~400. Estrategia `ask-on-risk`: la cadena se decide cuando el usuario pida el PR. El árbol ya está encadenado — `feature/conversation-detail-panel` → `main`, y `feature/password-recovery` → `feature/conversation-detail-panel` — que es la estrategia `feature-branch-chain`.

### L9 — «No llegan los correos»: el catcher estaba excluido del stack (2026-11-28)

El reporte fue «no estoy recibiendo los correos, seguramente no hay una conexión correcta con Supabase Auth». **La conexión con Auth nunca estuvo rota.** La evidencia:

| Comprobación | Resultado |
|---|---|
| `POST /auth/v1/recover` (la llamada que hace la página) | Llega a Auth y responde `500 unexpected_failure` con `Error sending recovery email` — un error **generado por GoTrue**, no un fallo de red ni de credenciales |
| `POST /auth/v1/admin/generate_link` (mismo servidor, misma clave) | `200` con un `action_link` válido: Auth responde bien |
| `supabase status` | `supabase_inbucket_*` en **Stopped services** |
| `docker ps` | No existía el contenedor del catcher de correo |
| Config del stack | **Sin** sección `[local_smtp]` → deshabilitado |

GoTrue manda el correo por SMTP a `supabase_inbucket_<proyecto>`; si ese contenedor no existe, el envío falla. El stack se había arrancado con `--exclude …,mailpit,…`.

**Corrección:** `[local_smtp] enabled = true, port = 54324` en el config del stack (y en `supabase/ci/config.toml`, que es la base que copia el stack de desarrollo; CI excluye `mailpit` al arrancar, así que ahí no cambia nada) y reinicio del stack conservando el volumen. Datos intactos: 14 usuarios, 178 conversaciones, 1 nota.

**Verificación de punta a punta, ya con el catcher:**

| Paso | Resultado |
|---|---|
| «¿Olvidaste tu contraseña?» → correo → «Enviar enlace» | La pantalla confirma (sin decir si la cuenta existe) |
| Bandeja de Mailpit (`http://127.0.0.1:54324`) | Llega «Reset your password» para el usuario sintético |
| Abrir el enlace del correo | Aterriza en `/recuperar-clave` y aparece el formulario de la clave nueva |
| Guardar la clave y entrar | `Contraseña cambiada` → `/inbox` con la clave nueva |
| `POST /auth/v1/recover` | Ahora `200` (antes `500`) |

**Allowlist de redirección:** el `redirect_to` se valida por **origen**, no por ruta. `http://localhost:5173/otra-ruta` se respeta y `https://evil.example/steal` cae al Site URL desnudo. Por eso `/recuperar-clave` funciona sin agregarla explícitamente al `additional_redirect_urls`; en el proyecto alojado sí hay que agregar la URL de producción a **Redirect URLs**.

### L10 — «No obtengo forma de reiniciar mi contraseña»: el hash se perdía (2026-11-28)

El operador abría el enlace del correo y volvía a ver el formulario del correo. Reproducido con navegador real, eran **dos** defectos:

| Escenario | Antes | Ahora |
|---|---|---|
| El enlace ya se usó o venció (`#error=…&error_code=otp_expired`) | Formulario del correo, en silencio | Aviso «El enlace ya venció o ya se usó. Pide uno nuevo.» + formulario |
| Recargar (o un HMR de Vite) en la fase de clave nueva | Volvía al formulario del correo | Sigue en el formulario de la clave nueva |

**Causa del segundo:** la fase se deducía solo de `window.location.hash`, y el cliente de Supabase consume el hash al arrancar (lo cambia por una sesión y lo borra). Leerlo al montar la página es una carrera: en una carga lenta el hash ya no está y el evento `PASSWORD_RECOVERY` pudo emitirse antes de que el efecto se suscribiera.

**Corrección:** `src/lib/recovery-link.ts` captura el hash y lo marca en `sessionStorage` **antes** de `createClient` (`lib/supabase.ts` lo llama al importarse). Sin hash pero con marca, la página entra en la fase `checking` y resuelve con `getSession()`: sesión viva → formulario de la clave; sin sesión → pedir otro enlace. La marca se limpia al guardar la contraseña o al descubrir que ya no hay sesión.

**El aviso del enlace no rompe la regla de enumeración:** habla del token, no de si la cuenta existe.

**Verificado:** sesión normal en `/recuperar-clave` → formulario del correo (no secuestra la sesión); enlace nuevo → clave nueva → `Contraseña cambiada` → login en `/inbox`; mismo enlace otra vez → aviso visible; recarga en la fase de la clave → el formulario sigue. 19 casos del contrato en verde.

### L11 — Corte de identidad: Supabase Auth sale del CRM (2026-11-29)

**Petición del usuario (verbatim):**

> 1. Antes de borrar haz la migración para que ahora se usen las cuentas de crm_identity.users.
> 2. Haz la migración del login a las cuentas dentro de la tabla crm_identity.users
> 3. Cambia para que la contraseña deba ser 10-50 caracteres. Que exija mínimo 1 letra mayúscula, 1 letra minúscula, 1 número y 1 símbolo.

**Qué se hizo**

1. **Corte de la clave foránea.** `supabase/operator/private-profile-cutover.sql` corrió con paridad completa (15 perfiles, 15 cuentas privadas, 0 sin credencial, 0 discrepancia de correo). `public.profiles.id` ahora referencia `crm_identity.users(id)`.
2. **Borrado de las cuentas de Auth.** `auth.users` quedó vacío (15 filas) y `auth.identities`/`auth.sessions` también. Los 96 tickets, 178 conversaciones y 15 perfiles quedaron intactos. Respaldo previo en `~/supabase-dev/onano-support-dev/backups/pre-private-cutover-*.dump`.
3. **El login es `crm_identity`.** La API acepta únicamente la cookie opaca de sesión: se borraron el camino del `Authorization: Bearer`, el cliente SSR de Supabase (`lib/supabase/server.ts`) y el modo `legacy`. La SPA quedó sin `@supabase/supabase-js`.
4. **Política de contraseña 10–50** con mayúscula, minúscula, número y símbolo, en `passwordProblem()` (`apps/api/src/services/private-auth/crypto.ts`), con `password-policy.test.ts`.

**Cuenta real:** `b.nunez@hotmail.es` quedó inscrita en el stack local con perfil `admin` y 34 permisos; el login verificado devuelve `204` + cookie `HttpOnly` y `/api/me` devuelve el mismo UUID. El proyecto alojado NO se tocó.

**Verificación:** 486 pruebas de API, 107 de web, typecheck, build y oxlint en verde; gate `private-identity` 10/10 con GoTrue detenido; `scripts/dev/backup-private-identity.sh` en `pilot` y `cutover`.

**Pendiente:** el usuario pidió commits y PR en este tramo; nada está commiteado todavía.

### L12 — La base de datos es el proyecto de Supabase en la nube (2026-11-30)

**Corrección del usuario (verbatim):**

> Estás cometiendo un error porque se debe utilizar la base de datos dentro de Supabase en la nube. Entiendo que puedas creer que la base de datos se perdió anteriormente pero verifiqué que la base de datos todavía no tiene más información de la que ya tiene actualmente. Nunca tuvo conversaciones u otra información extra a la que tiene.
>
> Ya actualicé el archivo /Users/bradrez/Documents/atlas/projects/whatsapp-CRM/apps/api/.env para que tenga las credenciales de conexión con Supabase en la nube.
>
> Lo único que quiero es que ya no utilice Supabase Auth para iniciar sesión.

**Qué se hizo**

1. **El proyecto en la nube es la base de datos.** `apps/api/.env` y `apps/web/.env` apuntan a `nlhfnryxvpzqynvyiduw.supabase.co`. El stack local queda como entorno desechable del CI y de las suites de integración.
2. **Esquema**: la nube tenía 23 migraciones y le faltaban 7 (E1 + autorización de conversaciones/adjuntos + retención + inbound + incidentes). Aplicadas las 7 y una más (`20261130000000_private_identity_cutover_hardening.sql`): `revoke create on schema public from public` (el proyecto alojado da CREATE a PUBLIC; el stack local no) y `drop trigger on_auth_user_created` + `drop function public.handle_new_user` (el camino de signup de GoTrue ya no es válido con la FK nueva). Total: 30 migraciones, datos intactos (2 perfiles, 3 tickets, 3 clientes, 3 proyectos).
3. **Logins dedicados en la nube**: `crm_auth_runtime` (API) y `crm_auth_operator` (CLI del operador), con TLS verificado contra la CA de Supabase (`supabase-root-ca.pem`, 600, fuera del repo). El pool rechaza el login si el runtime hereda CREATE de PUBLIC — por eso el revoke va antes que la creación de los logins.
4. **Inscripción**: las 2 cuentas quedaron inscritas en `crm_identity.users` (paridad exacta: 2 perfiles = 2 cuentas privadas, 0 discrepancia de correo). La contraseña de `b.nunez@hotmail.es` es la que el usuario eligió; la de `soporte1@onanoglobal.com` se generó y quedó en `~/supabase-dev/onano-support-dev/credenciales-generadas.txt` (600, fuera del repo) para entregarla fuera de banda.
5. **Corte**: `supabase/operator/private-profile-cutover.sql` corrido en la nube (FK de `profiles` → `crm_identity.users`) y `auth.users` borrado (2 → 0). Respaldo previo verificado: `~/supabase-dev/backups/pre-cloud-cutover-20261130T013120/` (public + crm_identity + auth, con sha256).
6. **Verificación real**: `POST /api/identity/login` → `204` + cookie `HttpOnly`; `/api/me` → el mismo UUID, `role_key=admin`, 35 permisos; tickets 3, clientes 3, usuarios 2, `/api/me` sin cookie → `401`.

**Dos defectos encontrados y corregidos**

- **`PATCH /api/me` devolvía 403 en la suite E1.** No era un problema de permisos: el middleware exige el `Origin` de la SPA en toda mutación (la sesión es una cookie propia) y el helper de la prueba no lo mandaba. La prueba ahora manda `Origin`.
- **`local-env.sh` sobrescribía `apps/api/.env`.** Con la nube como base de datos, correr el setup local borraba las credenciales reales. Ahora escribe `apps/*/.env.stack` y **no toca `.env`** (verificado por hash antes/después).

**Pendiente**: la contraseña generada de `soporte1@onanoglobal.com` hay que entregársela a esa persona fuera de banda; el cambio de la de `b.nunez@hotmail.es` en la nube no se ha hecho (la cuenta local y la de la nube son la misma credencial que eligió el usuario).

