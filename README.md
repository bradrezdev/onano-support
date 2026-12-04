# WhatsApp CRM — ONANO Global

CRM interno para gestionar incidencias (pagos, registros, movimientos de red, envíos) ligadas a clientes, y para atender conversaciones de WhatsApp en equipo.

Los **clientes** no inician sesión: son registros de control interno. Los **usuarios** del sistema son Admin, Supervisor y Soporte, más los roles personalizados que un Admin crea desde la UI.

---

## Índice

- [Stack](#stack)
- [Arquitectura](#arquitectura)
- [Base de datos](#base-de-datos)
- [Roles y permisos](#roles-y-permisos)
- [El panel de detalle del chat](#el-panel-de-detalle-del-chat)
- [Twilio](#twilio)
- [Puesta en marcha](#puesta-en-marcha)
- [Flujo de trabajo](#flujo-de-trabajo)
- [Verificación](#verificacion)
- [Estructura del repositorio](#estructura-del-repositorio)
- [Consideraciones operativas](#consideraciones-operativas)

---

## Stack

| Capa | Tecnología |
|---|---|
| **API** | Next.js 16.4.6 (App Router) · TypeScript strict · Zod 4 · puerto 3000 |
| **Web** | React 19 · Vite · Tailwind v3 · Zustand · React Router v6 · puerto 5173 |
| **Datos** | Supabase (Postgres + Storage). Supabase Auth quedó fuera del CRM: las cuentas viven en `crm_identity.users` |
| **Mensajería** | Twilio WhatsApp (webhooks entrantes + estados) |
| **Paquetes** | pnpm v11 con workspaces |
| **Tests** | Vitest 2 (unit + integración) · Playwright (E2E) · smoke scripts contra la DB real |

**Una regla estructural:** el SPA nunca habla con Postgres. Todo pasa por la API, que es la única que conoce el esquema.

---

## Arquitectura

```
┌─────────────────┐        cookie de sesión (HttpOnly)       ┌──────────────────┐
│  apps/web       │ ────────────────────────────────────────▶ │  apps/api        │
│  React 19 SPA   │ ◀──────────────────────────────────────── │  Next.js 16      │
│                 │         JSON + ApiError(status, code)      │  46 route        │
│  Zustand store  │                                           │  handlers        │
│  apiFetch()     │                                           │        │         │
└─────────────────┘                                           │        ▼         │
                                                              │  src/services/   │
                                                              │  lógica + SQL    │
                                                              └────────┬─────────┘
                                                                       │
                                                        service_role │ (BYPASSES RLS)
                                                                       ▼
                                                              ┌──────────────────┐
                                                              │  Supabase       │
                                                              │  Postgres +     │
                                                              │  Storage        │
                                                              └──────────────────┘
```

**Las tres capas y qué les corresponde:**

| Capa | Responsabilidad | No debe |
|---|---|---|
| `apps/web/src/pages` | Render, interacción, estado de UI | Hablar con Supabase directamente |
| `apps/api/src/app/api` | Validar entrada (Zod), traducir a status codes, chequear permisos | Ejecutar queries |
| `apps/api/src/services` | Toda la lógica de negocio y las queries | Saber de HTTP |

Los servicios lanzan errores tipados (`TicketValidationError`, `ThemeError`, `RoleValidationError`, `UserValidationError`, `ConversationError`, `AttachmentError`, `LinkError`) con `status` + `code`. Las rutas los traducen. Una validación que devuelve 400 desde el servicio es un acierto: el error de negocio y el de transporte se mantienen separados.

---

## Base de datos

Postgres de Supabase, 24 tablas, esquema 100% en SQL (no Prisma ni Drizzle). La migración se aplica con `db:migrate`, que corre los archivos de `supabase/migrations/` en orden y es idempotente.

> **El repo es la fuente de verdad del esquema.** `public.schema_migrations` es solo contabilidad de lo ya aplicado: si el ledger y el repo discrepan, el repo manda. Un cambio aplicado a mano a la base alojada **tiene que** aterrizar como migración, o toda instancia construida desde el repo (CI, la nube) nace con un esquema distinto. Ya pasó: el corte de identidad se aplicó a la nube con `supabase/operator/private-profile-cutover.sql` (un script MANUAL ONLY) y no como migración, así que el CI sembraba un perfil contra una FK que apuntaba a `auth.users` — la tabla que el corte dejó vacía.
>
> La FK que ata perfil e identidad la crea `20261202000000_private_profiles_identity_fk.sql`: `public.profiles.id → crm_identity.users(id)`, `ON DELETE RESTRICT` (borrar una identidad **no** borra el perfil: ahí vive la bitácora).

### Dominio: identidad y permisos

| Tabla | Propósito |
|---|---|
| `profiles` | Una fila por usuario. `role_key` apunta al rol; `role` es la columna legacy sincronizada solo para los tres slugs del sistema |
| `roles` | Catálogo de roles. `key` es el slug estable; `is_system` marca los tres que no se pueden borrar |
| `permissions` | Catálogo de 34 llaves de permiso, con `label` y `group_name` |
| `role_permissions` | Keyring: qué rol tiene qué llave. many-to-many con `granted_by` |
| `role_color_settings` | Color y desvanecido por rol, para las burbujas de los mensajes |
| `admin_audit_log` | Bitácora **append-only** de acciones administrativas (rol, suspensión, permisos). El cambio y su registro se escriben en la misma transacción |

### Quién puede cambiar qué (E1)

`anon` y `authenticated` **no tienen ningún privilegio sobre `public`**: la app habla con la base solo con `service_role`, y el SPA usa la clave publicable únicamente para Auth. Por eso el acceso directo a los datos por REST no existe, y la autoedición de perfil tampoco.

| Actor | Campos que puede cambiar | Vía |
|---|---|---|
| Cualquiera (su propio perfil) | `display_name`, `phone` | `PATCH /api/me` — el cuerpo es el allowlist completo (`z.strictObject`); cualquier otra clave se rechaza, no se ignora |
| Admin con `admin.assignRole` | `role_key`, `suspension`, `display_name` de otro usuario | `PATCH /api/users/[id]` → `admin_update_profile` (transaccional + auditado) |
| Admin con `admin.manageRoles` | Permisos de un rol | `PATCH /api/roles/[id]` → `admin_replace_role_permissions` (transaccional + auditado) |

Las columnas de credenciales de Twilio se eliminaron de `profiles`: ningún código las leía y la política de lectura las exponía a cualquier usuario autenticado.

### Dominio: clientes y conversaciones

| Tabla | Propósito |
|---|---|
| `contacts` | Clientes. `whatsapp_number` en E.164 y único; búsqueda por nombre con índice trigram (`gin_trgm_ops`) |
| `tags` / `contact_tags` | Etiquetas de cliente (many-to-many) |
| `conversations` | Hilo de WhatsApp por cliente. `assigned_agent_id`, `escalated_to_id`, contador de no leídos |
| `messages` | Mensajes de WhatsApp. `twilio_sid` para correlacionar con Twilio |
| `conversation_tickets` |many-to-many entre conversación y ticket |
| `notes` | Notas internas del equipo, ancladas a un cliente o a una conversación. **Nunca son WhatsApp**: el buzón de las anotaciones es distinto del de los mensajes |
| `pipeline_stages` / `conversation_stages` | **Reservadas, sin uso.** 0 filas y 0 referencias en el código |

### Dominio: proyectos y tickets

| Tabla | Propósito |
|---|---|
| `themes` | Proyectos. Agrupan fases |
| `flows` | Fases de un proyecto. `is_terminal` marca la fase de cierre; `group_key` mapea a un grupo compartido |
| `flow_groups` | Vocabulario compartido: `pendiente`, `en_trabajo`, `en_espera`, `terminado` |
| `categories` | Taxonomía de dos niveles (`parent_id` self-referente) |
| `tickets` | 22 columnas: cliente, categoría, proyecto, fase, asignado, estado, prioridad, `due_at`, `is_major`, `deleted_at` |
| `ticket_messages` | Respuestas internas dentro del ticket (distinto de `messages`, que es WhatsApp) |
| `ticket_message_attachments` | many-to-many que fija un mensaje de WhatsApp a un ticket como evidencia |
| `ticket_history` | Auditoría append-only: actor, acción, payload |

### Mecanismos que no se ven en el esquema

**Triggers.** La base hace trabajo que el código no tiene que hacer:

| Trigger | Efecto |
|---|---|
| ~~`handle_new_user`~~ | **Retirado** (`20261130000000_private_identity_cutover_hardening.sql`): el CRM ya no inscribe cuentas por el camino de Auth. La cuenta y su perfil los crea `crm_identity.create_account` en una transaccion |
| `roles_protect_system` / `roles_protect_key` | Impiden borrar los roles del sistema y renombrar su `key` (referenciado por `profiles.role_key` y `role_color_settings.role`) |
| `*_touch_updated_at` | Mantienen `updated_at` en `contacts`, `categories`, `themes`, `flows`, `tickets` |
| `messages_bump_conversation` | Actualiza la conversación al llegar un mensaje |
| `conversations_reset_unread_on_assign` | Al asignar una conversación, reinicia el contador de no leídos |

**Funciones.**

| Función | Para qué |
|---|---|
| `resolve_permissions(p_profile_id)` | Resuelve el keyring completo de un usuario en un viaje. Es lo que consume `/api/me` |
| `create_conversation_incident(...)` | Abre un ticket para el cliente de la conversación y lo vincula en la **misma transacción**. Idempotente por `p_ticket_id`: un reintento devuelve el mismo ticket en vez de abrir una segunda incidencia |
| `ticket_history_is_append_only()` | Aserta la invariante del historial |
| `current_user_role_safe()` | Acceso al rol desde SQL sin filtrar filas |

**RLS: por qué hay `REVOKE` y no solo políticas.** El cliente `service_role` **bypasea RLS** — es la única credencial que usa la API. Una política RLS no protege nada contra él. La defensa real es a nivel de privilegio: `ticket_history` es append-only porque tiene

```sql
revoke update, delete, truncate on public.ticket_history from service_role;
grant select, insert on public.ticket_history to service_role;
```

La app solo hace `INSERT` ahí, así que el candado no le cuesta nada y ni siquiera la propia service key puede reescribir el historial. Si añades una restricción de escritura, revoca el privilegio: una política sola es decorativa.

**Soft delete.** `deleted_at` es un eje aparte de `status`. Las listas de trabajo filtran `.is('deleted_at', null)`; la papelera usa `.not(...)`. Los índices son parciales sobre las filas vivas.

---

## Roles y permisos

**El modelo: los permisos son datos, los roles son conjuntos de llaves.**

`public.permissions` es el catálogo de 34 llaves. `public.roles` agrupa esas llaves en un keyring. `profiles.role_key` apunta a un rol por slug. `resolve_permissions()` resuelve el keyring de un usuario en un viaje y `/api/me` lo entrega al SPA.

Un rol sin llaves es una **respuesta válida, no un fallo**: existe, se ve vacío, y el Admin lo llena. Nunca se degrada a "sin permisos = todo permitido".

### Catálogo de permisos (34 llaves en 6 grupos)

**Cuentas** — `admin.createUser` · `admin.suspendUser` · `admin.deleteUser` · `admin.assignRole` · `admin.manageRoles` · `admin.viewAudit` · `admin.viewAccounts`

**Clientes** — `contact.read` · `contact.create` · `contact.update` · `contact.delete`

**Categorías** — `category.create` · `category.update` · `category.delete` · `subcategory.create` · `subcategory.delete`

**Proyectos** — `theme.create` · `theme.delete` · `flow.create` · `flow.delete`

**Tickets** — `ticket.read` · `ticket.create` · `ticket.update` · `ticket.assign` · `ticket.close` · `ticket.reopen` · `ticket.moveFlow` · `ticket.reply` · `ticket.delete` · `ticket.markMajor`

**Conversaciones** — `conversation.read` · `conversation.assign` · `conversation.reassign` · `conversation.escalate`

### Roles precargados

| Rol | Sistema | Alcance |
|---|---|---|
| **Admin** | sí | Las 34 llaves. Acceso total, incluida auditoría y gestión de roles |
| **Supervisor** | sí | Opera el equipo: asigna, reabre, reasigna, mueve en el pipeline, marca incidencias mayores. Crea y edita categorías y proyectos, crea fases, gestiona clientes. **No** borra categorías, proyectos ni fases, y no toca cuentas ni auditoría |
| **Soporte** | sí | Atiende lo que toma: crea, edita y responde tickets, ve y responde conversaciones, pide apoyo, ve y crea clientes. No asigna, no cierra, no reabre |
| **Auditor** | no | Solo lectura de auditoría y respuesta en tickets. Creado desde la UI en `/roles` |

### El color vive en dos tablas

`roles.color` pinta los badges; `role_color_settings.base_color` pinta las burbujas de los mensajes, vía custom properties CSS (`--role-admin`). El espejo bidireccional está en los **servicios**, no en la UI, para que cualquier ruta que toque el color deje las dos alineadas — ya divergieron una vez (`admin` tenía `#5692ff` en una y `#85baff` en la otra). Un rol personalizado solo alcanza `roles`; la UI lo dice en vez de mostrar un color que aparenta estar vivo.

### Reglas de enforcement

- **Todo se verifica en el backend.** Ocultar un botón es un letrero sin puerta: cada ruta llama `requirePermission`, así que una petición fabricada se rechaza sin importar qué pinte el SPA.
- **Mezclar campos con permisos distintos en un `PATCH` exige la llave exacta de lo que toca.** En `PATCH /api/tickets/:id`: renombrar es `ticket.update`, reasignar es `ticket.assign`, mover de fase es `ticket.moveFlow`. Pedir la unión dejaría que quien solo puede renombrar también reasigne.
- **Un keyring vacío no hereda los poderes de la columna legacy.** El cliente decide por `permissions != null` ("¿ya llegó el keyring?"), nunca por `length > 0` — esa comprobación le regalaría a un rol recién creado todos los poderes de su `role` heredada.

---

## El panel de detalle del chat

El chat va acompañado de un panel con el detalle del contacto, el responsable, las incidencias y las notas internas de la conversación. En escritorio es una columna a la derecha del hilo (360 px); en pantallas estrechas se abre desde «Detalle del contacto» y se cierra con «Volver al chat».

| Ruta | Método | Permiso | Qué hace |
|---|---|---|---|
| `/api/conversations/:id/incidents` | GET | `conversation.read` + `ticket.read` | Los tickets vinculados al chat |
| `/api/conversations/:id/incidents` | POST | `conversation.read` + `ticket.create` | Abre un ticket para el cliente del chat y lo vincula, en una transacción |
| `/api/conversations/:id/notes` | GET | `conversation.read` | Las notas internas del chat |
| `/api/conversations/:id/notes` | POST | `conversation.assign` | Escribe una nota interna |

**Los permisos son por sección, no de la pantalla.** Leer las incidencias pide `ticket.read` y abrirlas pide `ticket.create`; leer las notas pide `conversation.read` y escribirlas pide `conversation.assign`. Cada ruta comprueba además el acceso a la conversación (`canAccessConversation`) y, para escribir una nota, la titularidad (`canWriteConversation`): un chat sin titular hay que tomarlo antes.

**Una nota interna nunca es un mensaje de WhatsApp.** Las notas viven en `notes`; los mensajes de WhatsApp, en `messages`. Ninguna ruta escribe la primera desde la segunda, así que el buzón de las anotaciones y el del cliente son distintos por construcción.

**Abrir una incidencia es una sola escritura.** La función SQL `create_conversation_incident` inserta el ticket, su bitácora y el vínculo en la misma transacción. El id del ticket lo elige el cliente y lo mantiene entre reintentos: si algo falla, un reintento devuelve el MISMO ticket en vez de abrir una segunda incidencia para el mismo problema. El control de esa garantía vive contra la base real (`apps/api/integration/conversation-incident.test.ts`).

**El chat no se desmonta al abrir el panel**, así que el borrador y la posición de lectura sobreviven sin guardar nada a mano. Al abrirlo el foco entra al panel; al cerrarlo vuelve al botón que lo abrió. Cada sección descarta la respuesta tardía de la conversación anterior: el panel nunca muestra el contacto de un cliente junto a las notas de otro.

Los estados vacíos («Sin incidencias abiertas», «Aún no hay notas internas») aparecen solo cuando la carga autorizada de esa sección terminó; si la carga falla, se muestra el error, nunca el vacío.

---

## Recuperación de contraseña

El login ofrece «¿Olvidaste tu contraseña?», que lleva a `/recuperar-clave`. Esa página tiene dos momentos:

| Momento | Qué hace | Quién manda el correo |
|---|---|---|
| Petición | El operador escribe su correo y la aplicación pide un enlace a `POST /api/identity/forgot` | **La API del CRM**, por su propio SMTP (`CRM_SMTP_*`) |
| Cambio | El enlace llega con el token de un solo uso en el fragmento (`#reset=…`); el operador escribe la contraseña nueva y la API la consume (`POST /api/identity/reset`) | — |

La respuesta es la **misma exista o no la cuenta** («Si ese correo tiene una cuenta, te enviamos un enlace»): una pantalla que dice «ese correo no existe» sirve para enumerar cuentas.

**La respuesta también es la misma si el envío falla.** El servidor solo intenta mandar el correo cuando la cuenta existe, así que un error de envío es un oráculo de existencia: ese error queda en la **consola del navegador**, nunca en la pantalla.

**Un enlace vencido o ya usado se dice en pantalla.** La API responde `400 invalid_link` y la página avisa («No se pudo cambiar la contraseña. Revisa el enlace o pide uno nuevo.»). Ese aviso es del enlace, no de la cuenta: no rompe la regla de no enumerar.

**Recargar no pierde el formulario de la contraseña.** El token se lee del fragmento al montar la página y se borra de la URL en el acto; si la URL ya no lo trae, la página pide un enlace nuevo.

**La instancia efímera del CI entrega el correo a Mailpit.** La bandeja está en **http://127.0.0.1:54324** (el `[local_smtp]` del config de esa instancia) — ahí aparece el enlace, no en el correo real del operador. Sin SMTP configurado (`CRM_SMTP_*`), la API responde lo mismo y no envía nada: el enlace se entrega por el terminal del operador con `scripts/private-identity.ts reset <uuid>`.

---

## Identidad del CRM

El CRM autentica con **credenciales propias** (`crm_identity.users`, verificador Argon2id) en lugar de Supabase Auth, conservando UUID, perfiles, roles y permisos. No cambia Database ni Storage de Supabase; el navegador usa una cookie `HttpOnly`, `SameSite=Strict` (host-only, `Secure` sobre HTTPS) y la API valida permisos en cada petición.

| Pieza | Dónde |
|---|---|
| Login | `POST /api/identity/login` → cookie de sesión opaca |
| Recuperación | `POST /api/identity/forgot` + `/reset`; el enlace lo envía la **API** (SMTP propio) |
| Alta de cuenta | `POST /api/users`: cuenta y perfil en una sola transacción |
| Verificador | Argon2id (`m=65536,t=3,p=1`), solo en `crm_identity.users` |

La contraseña debe tener **10–50 caracteres** con al menos una mayúscula, una minúscula, un número y un símbolo.

Un operador autorizado inscribe la cuenta **por UUID** con una clave nueva en una terminal sin eco; no se leen ni convierten los verificadores de Supabase Auth:

```bash
set -a; . ~/.supabase-dev/whatsapp-crm/private-operator.cloud.env; set +a
pnpm --filter @crm/api exec tsx scripts/private-identity.ts enroll <uuid-del-perfil>
```

El DSN del operador vive **fuera del repo** (`~/.supabase-dev/whatsapp-crm/private-operator.cloud.env`, modo 600). La API nunca lo necesita.

Contrato HTTP, aceptación local con cuentas sintéticas, respaldo/restauración y condiciones de corte: [docs/private-identity.md](docs/private-identity.md) y [docs/private-identity-acceptance.md](docs/private-identity-acceptance.md). El job `private-identity` de CI lo prueba con GoTrue detenido.

## Twilio

### Variables de entorno

| Variable | Para qué | Estado |
|---|---|---|
| `TWILIO_ACCOUNT_SID` | Identificador de la cuenta | **En uso** (obligatoria para enviar) |
| `TWILIO_AUTH_TOKEN` | Credencial con la que se valida la firma (SDK de Twilio) | **En uso y obligatoria** |
| `TWILIO_API_KEY` + `TWILIO_API_SECRET` | Credenciales de las llamadas salientes a la API REST de Twilio y de la descarga de medios (HTTP Basic Auth) | **En uso y obligatorias** para enviar |
| `TWILIO_WHATSAPP_FROM` | Número emisor, con prefijo de canal: `whatsapp:+12058946147` | **En uso** |
| `WEBHOOK_BASE_URL` | Origen **público** del webhook: la URL contra la que se valida la firma | **En uso y obligatoria** |

> Las dos credenciales hacen cosas distintas y no se intercambian: el **Auth Token** solo compara firmas (no sale de la API); las **API Keys** son las que hablan con la API REST y se pueden revocar.
>
> Sin `TWILIO_AUTH_TOKEN` o sin `WEBHOOK_BASE_URL` el webhook responde **503** y no escribe nada: la validación de la firma nunca se omite. Sin las API Keys, el envío responde **503** y **no registra** el mensaje: es preferible que el agente vea «no se pudo enviar» a un envío fantasma.

### Webhooks

| Ruta | Método | Qué hace |
|---|---|---|
| `/api/webhooks/twilio` | POST | Mensajes entrantes. Valida la firma, crea el cliente si no existe, reutiliza (y reabre) su hilo del canal y registra el mensaje |
| `/api/webhooks/twilio/status` | POST | Estados de entrega (`queued`, `sent`, `delivered`, `read`, `failed`), correlacionados por `MessageSid` |

Para configurarlos en la consola de Twilio, apuntá el webhook de mensajes a `https://<tu-dominio>/api/webhooks/twilio` (método POST) y el de estados a `https://<tu-dominio>/api/webhooks/twilio/status`.

### Validación de firma

Con el paquete oficial `twilio` (`twilio.validateRequest`), contra la **URL pública**: `WEBHOOK_BASE_URL` (origen) + la ruta + el query string. **No** contra `request.url` de Next: detrás de un proxy el esquema/host/puerto son los internos y toda petición legítima caería en 403.

El fragmento de la URL no entra en el cálculo de la firma (ahí viajan los overrides de conexión de Twilio), así que la URL pública se reconstruye sin él.

### Recepción entrante

Todo el camino entrante se resuelve en **una** transacción (`accept_inbound_whatsapp`, `SECURITY DEFINER`, con bloqueo de aviso por cliente):

- El cliente se busca por número normalizado y **se crea si no existe** (con el nombre de perfil de WhatsApp cuando viene). Antes se descartaba.
- El hilo se busca por **(cliente, canal)** — `conversations.channel` — y se **reutiliza**. Si estaba `closed`, se **reabre** con el mismo `conversation_id`: no se crea un segundo hilo.
- El mensaje se inserta **ignorando un `MessageSid` repetido**, y la operación devuelve si se insertó de verdad: el contador de no leídos se mueve **una** vez.

El **acuse** es TwiML vacío (`<?xml version="1.0" encoding="UTF-8"?><Response></Response>`) y solo se emite cuando la recepción quedó guardada o se comprobó que ya lo estaba. Un `MessageSid` repetido recibe el mismo TwiML vacío: Twilio no debe reintentar un evento ya procesado.

Un **fallo temporal de almacenamiento responde 5xx, nunca 200**: un 200 sería un mensaje perdido sin que nadie lo note.

### Envío saliente

`POST /api/conversations/:id/messages` **manda** la respuesta del agente a WhatsApp. El orden no es decorativo:

0. **Se comprueba la asignación del chat** (una lectura: `assignment_changed` es un 409). Va primero a propósito: si un agente no es el titular, su error tiene que ser de autorización — no un 503 por la configuración de Twilio ni un 409 de ventana. La escritura vuelve a validar con el chat bloqueado: el SQL es la puerta, esta comprobación es la UX.
1. **Se comprueba la ventana de atención de 24 h** (desde el último mensaje **del cliente**). Fuera de la ventana, Meta no admite texto libre: hace falta una plantilla aprobada. Se comprueba **antes de escribir nada**, así que no queda un mensaje que nunca salió.
2. **Se registra** el mensaje con `append_outbound_message`, que valida la asignación del chat en la misma transacción. Si el agente ya no es el titular, **no se escribe ni se envía nada**.
3. **Se envía** a Twilio (con reintento automático ante `429`). Si el envío falla, la fila queda marcada `failed`: el agente ve que no salió.

El cliente se escribe al `whatsapp:` del contacto y el emisor al `whatsapp:` del número configurado. El `MessageSid` y el estado real quedan en la fila, y el webhook de estados los va actualizando.

### Política de reintentos (piloto)

Por defecto Twilio reintenta **una** vez y solo ante fallo de conexión (`rc=1`, `rp=ct`): **un 5xx no se reintenta**. Para que se reintente hay que configurar la URL del webhook en la consola de Twilio con los overrides de conexión (`#rc=3&rp=5xx,ct,rt`) o con la Webhooks configuration API. Esos overrides viajan en el **fragmento** de la URL, que no forma parte de la firma. Es un requisito de configuración de la consola, no de código.

### Qué NO está cableado

- **El envío saliente manda de verdad**, pero solo dentro de la ventana de atención de 24 h. Fuera de esa ventana WhatsApp exige una **plantilla aprobada** (Content API) y la app lo dice con `409 window_closed`: todavía no hay plantillas configuradas.


---

## Puesta en marcha

### Requisitos

Node 22+, pnpm v11, y un proyecto Supabase (Postgres + Storage). El CRM autentica con credenciales propias (`crm_identity.users`), no con Supabase Auth.

### 1. Dependencias

```bash
pnpm install
```

### 2. Variables de entorno

`apps/api/.env`:

```bash
SUPABASE_URL=https://<proyecto>.supabase.co
SUPABASE_SECRET_KEY=<service_role>       # backend only — nunca en el navegador
DATABASE_URL=postgresql://...            # para scripts/db.ts (superuser)

TWILIO_ACCOUNT_SID=AC...
TWILIO_API_KEY=SK...          # credenciales de las llamadas salientes
TWILIO_API_SECRET=...
TWILIO_AUTH_TOKEN=...         # solo para validar las firmas de los webhooks
TWILIO_WHATSAPP_FROM=whatsapp:+525551234567
WEBHOOK_BASE_URL=https://<tu-dominio>
```

`apps/web/.env`:

```bash
VITE_API_BASE_URL=                     # vacío: la SPA y la API comparten origen
VITE_SUPABASE_URL=https://<proyecto>.supabase.co
VITE_SUPABASE_ANON_KEY=<publishable key>
```

El prefijo es `VITE_` porque la web es una SPA de Vite: solo se expone al navegador lo que lleva ese prefijo. Los `NEXT_PUBLIC_*` son del backend (Next) y van en `apps/api/.env`.

`.env` y `.env.local` están en `.gitignore` a nivel de repo. Nunca los commitees.

### Despliegue en Vercel

El [`vercel.json`](./vercel.json) despliega `apps/api` como el servicio Next.js `api` y `apps/web` como el servicio Vite `web`, bajo un mismo dominio. Mantén el directorio raíz del proyecto Vercel en la raíz del repositorio para que se aplique esta configuración.

- `/api/*` se enruta al API; el resto del tráfico llega a la SPA. El fallback de `web` mantiene operativas las rutas directas de React Router.
- La SPA llama a `/api` en el mismo origen, **también en desarrollo local**: `VITE_API_BASE_URL` va **vacío** y el proxy de Vite (`apps/web/vite.config.ts`) reenvía `/api` a `localhost:3000`. No hay CORS en ninguna parte: la API no emite middleware (un servicio de Vercel no puede) y el guard de origen vive en la capa de auth de la API.
- Configura en Vercel las variables de runtime que requiere la API. `CRM_WEB_ORIGIN` debe ser el origen HTTPS exacto del dominio publicado, sin ruta ni barra final. Configura `WEBHOOK_BASE_URL` con ese mismo origen para validar las firmas de Twilio. No pongas secretos en variables `VITE_*`.
- Las vistas previas usan un origen distinto; como la API valida `CRM_WEB_ORIGIN` de forma exacta, también hay que configurarlo para el origen de preview antes de probar login o escrituras allí.
- No hacen falta bindings entre servicios: la llamada web→API ocurre desde el navegador por la ruta pública `/api`, y el API no llama a la web.

### 3. Esquema

```bash
pnpm --filter @crm/api db:migrate
```

Aplica todas las migraciones de `supabase/migrations/` en orden. Es idempotente: volver a correrlo no rompe nada. Si una migración revierte, el ejecutor **detiene la secuencia**, la deja PENDIENTE (no la registra) y sale con código distinto de 0.

### 4. Primer usuario

Ya no hay signup: la cuenta se inscribe con el CLI del operador, en una terminal de confianza (la contraseña no se escribe en argumentos ni en logs), y el perfil se crea en la misma transacción.

```bash
# El DSN del operador vive FUERA del repo.
set -a; . ~/.supabase-dev/whatsapp-crm/private-operator.cloud.env; set +a
pnpm --filter @crm/api exec tsx scripts/private-identity.ts enroll <uuid-del-perfil>
```

El alta por la API (`POST /api/users`) exige `admin.createUser` y, para un rol que no sea `soporte`, `admin.assignRole`; necesita `CRM_PRIVATE_PROVISIONING=enabled`.

### 5. Arrancar

```bash
pnpm dev          # API :3000 + Web :5173 en paralelo
```

---

## Flujo de trabajo

### Comandos

```bash
pnpm install / dev / dev:api / dev:web
pnpm build         # tsc -b + next build + vite build
pnpm typecheck     # genera los tipos de ruta de la API y luego tsc --noEmit en ambos workspaces
pnpm test          # vitest run en api y web
pnpm lint          # oxlint (solo web)
pnpm e2e           # Playwright
pnpm clean
```

### Verificación reproducible (la misma que corre CI)

```bash
CI=true pnpm install --frozen-lockfile   # lockfile congelado
pnpm --filter @crm/api typegen            # tipos de ruta: DEBEN existir antes de tsc
pnpm typecheck
pnpm test
pnpm --filter @crm/web lint               # oxlint: falla por ERRORES (hoy 0 errores, 24 warnings)
pnpm build
```

El job de E2E de CI levanta una **instancia efímera de Supabase** (Docker del runner), aplica las migraciones con el ejecutor del repo, siembra usuarios y datos **sintéticos** y corre las pruebas autenticadas de verdad:

```bash
pnpm --filter @crm/api test:integration   # E1: quién puede cambiar cada campo protegido
```

`pnpm --filter @crm/api typecheck` ya ejecuta `next typegen` antes de `tsc`: `apps/api` usa el global `LayoutProps` que Next genera, y sin ese paso un checkout limpio falla con `TS2304: Cannot find name 'LayoutProps'`.

**El build no necesita credenciales de base de datos.** Con `cacheComponents: true`, un GET Route Handler se prerenderiza en el build si no toca datos de runtime; lo que lo detiene es leer `request.headers`. Por eso el cliente de Supabase se crea **después** de la comprobación de sesión: si se creara antes, el build —que no tiene `SUPABASE_URL`— truena antes de llegar a la cookie y la ruta se cae con `Error occurred prerendering page`. Lo mismo con `/api/health`, que llama `connection()` para que su `time` no quede congelado en el build.

Node 22+ (`.nvmrc`), pnpm 11.22.0 (la versión sale de `packageManager`; no la fijes también en la acción de CI o la acción aborta con «Multiple versions of pnpm specified»).

El workflow acepta una entrada `controlled_failure` (`unit|lint|build|e2e`) que inyecta un fallo deliberado: sirve para **demostrar que la puerta correspondiente se pone roja**.

**Los registros limitan las tiradas anónimas por IP** (Docker Hub: 100 cada 6 h; ECR Public: 500 cada 6 h). Los runners de GitHub Actions comparten IP, así que el límite se alcanza sin aviso y el job muere por infraestructura con `Data limit exceeded` — un error que no dice nada del CRM. `scripts/ci/start-supabase-retry.sh` y `scripts/ci/private-identity/run.sh` reintentan **solo** ante un límite del registro, con espera creciente; cualquier otro error se propaga de inmediato (un fallo real no se reintenta).

### Tests

```bash
pnpm --filter @crm/api test src/services/users.test.ts   # un archivo
pnpm --filter @crm/api test -t "createUser"               # un caso
pnpm --filter @crm/web test:e2e                           # Playwright
pnpm --filter @crm/api test:integration                   # E1 contra una base real (solo en el CI: el guard rechaza el proyecto del CRM)
pnpm --filter @crm/web lint                               # oxlint
```

Los E2E protegidos hacen **skip silencioso** si faltan `E2E_EMAIL` y `E2E_PASSWORD`. Un "todo verde" puede ser cero tests ejecutados, así que en CI el conteo es una puerta: si no corrieron pruebas **autenticadas**, el job falla y E1 queda **PENDIENTE**:

```bash
E2E_EMAIL=... E2E_PASSWORD=... pnpm --filter @crm/web test:e2e
```

### La base de datos

La base de datos del CRM es el **proyecto de Supabase en la nube** (`nlhfnryxvpzqynvyiduw.supabase.co`). `apps/api/.env` y `apps/web/.env` apuntan ahí y el corte de identidad privada ya está aplicado: `auth.users` está vacío, `public.profiles.id` referencia `crm_identity.users(id)` y el login es solo la cookie opaca de la API.

```bash
pnpm --filter @crm/api db:migrate                       # esquema del repo, en orden
```

**No hay un segundo entorno del CRM**: el stack local de Supabase (CLI + Docker) se eliminó (2026-12-03); los datos y la identidad viven **solo** en el proyecto de la nube, y `pnpm dev` corre contra él. El CI levanta su propia instancia efímera en el runner (datos sintéticos): es el único lugar donde las suites que **crean registros** pueden correr. Tres guards lo impiden en cualquier otro destino y fallan con un mensaje claro, en vez de saltarse en silencio: `apps/api/integration/global-setup.ts` (suite de integración), `apps/web/e2e/global-setup.ts` (E2E) y la siembra sintética (`apps/api/scripts/seed-synthetic.ts`).

Hasta el 2026-11-29 el proyecto de la nube se trató como "proyecto anterior" de solo lectura y se creyó que había perdido datos; el usuario verificó que nunca tuvo más información de la que tiene. El registro histórico del incidente queda en `docs/diagnostico-base-compartida.md`.

El **esquema vive fuera de la base**: `supabase/migrations/*.sql` es la fuente de verdad; `public.schema_migrations` es solo contabilidad de lo ya aplicado.

Antes de habilitar datos reales, el validador da el veredicto:

```bash
pnpm --filter @crm/api exec tsx scripts/validate-access-controls.ts          # informe
pnpm --filter @crm/api exec tsx scripts/validate-access-controls.ts --strict # sale con 1 si algo queda PENDIENTE
```

El validador corre contra el **proyecto de la nube** (el entorno real): mientras el veredicto diga que ese entorno no puede recibir datos reales, **los datos se mantienen sintéticos**. Última corrida: **6 controles OK, 0 pendientes**.

### Autorización de conversaciones y adjuntos

- Escribir en un chat y transferirlo son operaciones **transaccionales** en la base (`append_outbound_message`, `reassign_conversation`, `take_conversation`): la validación del titular y el guardado ocurren en la misma operación, así que un chat que cambió de manos mientras el agente redactaba **no guarda nada** y la interfaz lo informa (`409 assignment_changed`).
- Transferir exige **motivo** y **versión vigente** (`{ assigned_agent_id, reason, expected_version }`); una versión obsoleta se rechaza con `409 version_conflict`. El cambio y su bitácora (`conversation_audit_log`) se escriben en la misma transacción.
- Los adjuntos se autorizan **por adjunto**: titular del ticket, titular del chat del mensaje, o admin/supervisor. Un ticket con evidencia de dos chats muestra toda al titular del ticket y solo la de su chat al agente que atiende ese chat.
- El archivo lo sirve la **API** (bytes, con `?download=1` para descargar): no hay URL firmada, porque sobrevivía a la pérdida de permiso. El bucket es privado y ya no tiene políticas para `authenticated`.
- **Desvincular no borra el objeto**: el borrado físico es una operación aparte (`POST /api/tickets/:id/attachments/:messageId/purge`) que exige admin/supervisor, que no quede ninguna referencia viva y que se haya pasado la ventana de conservación (`RETENTION_DAYS`), y deja bitácora en `attachment_purge_log`.

### Base de datos

```bash
pnpm --filter @crm/api db:migrate              # aplicar migraciones
pnpm --filter @crm/api db:exec "<SQL>"        # una sentencia o ./ruta.sql
pnpm --filter @crm/api db:query <tabla>
pnpm --filter @crm/api db:tables
```

El ejecutor de migraciones es honesto: una migración que revierte (por ejemplo, por un objeto duplicado) **queda PENDIENTE**, no se registra en `schema_migrations` y el proceso comunica el error con código de salida distinto de 0. El texto «already exists» no acredita que la migración se haya completado. `scripts/ci/prove-pending-migration.sh` lo demuestra en cada corrida de CI.

### Convenciones

- **El esquema es SQL.** Tabla o columna nueva → migración nueva (`<timestamp>_<nombre>.sql`) + `db:migrate`. Nunca edites una migración ya aplicada.
- **Las rutas llaman a servicios, nunca a Supabase directo.**
- **El cliente usa `api.get/post/put/patch/del`** de `apps/web/src/lib/api.ts`: envía la cookie de sesión y lanza `ApiError(status, code, message)`.
- **Identidad de cliente = E.164 normalizado**, en escritura *y* en búsqueda. Dos registros para una persona parten su historial.
- **`z.strictObject` cuando el allowlist del body es el punto del endpoint.** Con `z.object`, Zod descarta claves desconocidas: mandar `role` a `PATCH /api/me` devolvía 200 sin escribir nada — seguro, pero mentiroso.
- **Los cambios de esquema en el backend y en el cliente van en el mismo commit.** El cliente compila contra un contrato que el backend expone.
- **El `PRODUCT_SPEC.md` es la fuente de verdad del alcance.** Antes de una tarea, leelo. Al terminarla, actualizá el estado de los requisitos afectados.

---

## Verificación

El proyecto tiene tres niveles, y el tercero existe por una razón concreta.

```bash
cd apps/api
pnpm tsx scripts/smoke-batch.ts    # servicios contra la DB real
pnpm tsx scripts/smoke-http.ts     # route handlers sobre una sesión real
pnpm tsx scripts/make-e2e-admin.ts # admin temporal para E2E (bórralo después)
```

**Por qué los smoke tests existen:** los unit tests mockean Supabase, y un mock no tiene triggers, ni columnas, ni constraints. En este proyecto eso ya encontró tres bugs que las pruebas unitarias dejaron pasar — entre ellos un `INSERT` duplicado contra `profiles` que **fallaría el 100% de las veces en producción** y que ningún mock podía detectar.

`smoke-batch.ts` restaura lo que modifica. Los dos crean datos reales: nunca los corras contra una base compartida.

**Estado actual:** **541 API + 111 web** unitarias en verde, más **59 controles de aceptación** contra la base real (los cuenta `scripts/ci/count-access-controls.mjs`) y los Playwright del job E2E. Build limpio.

> `pnpm lint` hoy sale con **código 0**: oxlint falla por errores, no por warnings. Quedan **24 warnings y 0 errores** — casi todos preexistentes (`set-state-in-effect` y `exhaustive-deps` en el mismo patrón de carga de datos de casi todas las páginas). El error que sí había (`react-hooks/rules-of-hooks` sobre el fixture de Playwright) se corrigió; el conteo se publica en el resumen del job de CI.

---

## Estructura del repositorio

```
apps/
  api/                      # Next.js 16 — App Router bajo src/app
    src/app/api/            # 46 route handlers (tickets, conversations, users,
                            #   roles, themes, categories, webhooks, me, dashboard…)
    src/lib/                # auth.ts, origin-guard.ts, permissions.ts, phone.ts,
                            #   sanitize.ts, validate.ts, supabase/{server,admin}
    src/services/           # lógica de negocio y queries (tickets, conversations,
                            #   users, roles, themes, categories, audit, inbox,
                            #   whatsapp-inbound, conversation-notes,
                            #   conversation-incidents…)
    scripts/                # db.ts (admin SQL) + smoke scripts
  web/                      # React 19 + Vite
    src/pages/              # Login, Dashboard, Inbox, ConversationDetail, Contacts,
                            #   ContactDetail, Categories, Tickets, TicketNew,
                            #   TicketDetail, Pipeline, Themes, FlowEditor, Users,
                            #   UserDetail, Roles, RoleColors, Audit, Trash, Profile
    src/components/         # layout/ (AppShell, Sidebar, Topbar, ProtectedRoute,
                            #   RoleGuard) · ui/ (RichTextEditor) ·
                            #   conversation/ (ConversationDetailPanel, IncidentSection,
                            #   NoteSection, useConversationSection)
    src/lib/                # api.ts, permissions.ts, roleColors.ts, themes.ts, users.ts
    src/stores/auth.ts      # Zustand: sesión + keyring de permisos
    src/router.tsx          # createBrowserRouter con future v7_relativeSplatPath
    e2e/                    # Playwright
supabase/migrations/        # migraciones SQL — el esquema vive aquí (fuera de la base)
PRODUCT_SPEC.md             # fuente de verdad del alcance y estado de requisitos
CLAUDE.md                   # guía de trabajo para agentes y personas
```

---

## Consideraciones operativas

- **`scripts/db.ts` y los smoke tests usan `DATABASE_URL` (superuser) y la service-role key.** Nunca los apuntes a una base compartida o de producción.
- **El job de CI (`backup-restore.yml`) demuestra el respaldo desde disco**: crea un respaldo autocontenido sobre su instancia efímera, **detiene el origen**, lo restaura en otra instancia y verifica identidad, permisos, relación cuenta-chat, historial y bytes del adjunto. Ver `docs/respaldos.md`.
- **El service-role key es un superusuario de la base.** Trátalo como tal. Nunca debe llegar al navegador — por eso vive solo en `apps/api/.env` y `SUPABASE_SECRET_KEY` no tiene prefijo público.
- **`next dev` reinyecta `apps/api/AGENTS.md`** en cada arranque; no lo borres a mano.
- **Instancias de dev zombis.** `pnpm -r --parallel` no mata una instancia anterior. Antes de arrancar: `lsof -nP -iTCP:3000 -sTCP:LISTEN`. Matar solo la API no alcanza — la mitad web revienta igual con `EADDRINUSE`.
- **La ruta de un ticket nuevo sin `theme_id` no aparece en el tablero.** El pipeline filtra `theme_id != null`. Asignar un proyecto no es una feature separada: es lo que hace un ticket visible.
- **La cuenta y el perfil se crean en UNA transaccion** (`crm_identity.create_account`). No hay trigger de signup: `handle_new_user` se retiro en `20261130000000_private_identity_cutover_hardening.sql`.
- **Nomenclatura del producto:** "Proyectos" (antes "Temas") y "Clientes" (antes "Contactos"). Los clientes no inician sesión; los usuarios sí. No son sinónimos.
