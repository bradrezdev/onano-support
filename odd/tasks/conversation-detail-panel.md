# Panel de detalle del contacto (conversación) — Feature Document

**Objective**: Panel lateral derecho que acompaña al chat con el detalle del contacto, el responsable, las incidencias (tickets vinculados) y las notas internas de la conversación, con permisos por sección y flujo móvil «Detalle del contacto».
**Branch**: `feature/conversation-detail-panel` (desde `feature/whatsapp-inbound-reception`)
**Delivery strategy**: `ask-on-risk` — commits por unidad de trabajo (~400 líneas), la estrategia de PR en cadena se decide cuando el usuario pida el PR.
**Test runner**: `pnpm --filter @crm/api typecheck` + `pnpm --filter @crm/web typecheck` + `pnpm test` + `pnpm lint` + `pnpm build`; stack local de Supabase para las pruebas de humo.

---

## Specs

> Numeradas desde el prompt del usuario. Las comillas son textuales del prompt; los datos de los ejemplos son ficticios.

- **S1** "En escritorio coloca el panel a la derecha del chat." — el panel es una columna hermana del chat, no una tarjeta dentro del hilo.
- **S2** "En pantallas estrechas ábrelo desde «Detalle del contacto» y permite volver al chat conservando el borrador y la posición de lectura."
- **S3** "Al cambiar de conversación, actualiza el contacto, responsable, incidencias y notas de forma conjunta. Descarta respuestas tardías del contacto anterior."
- **S4** "Usa Inter si está disponible, blanco para la superficie y azul marino para la jerarquía. Separa secciones con espacio. Reserva un fondo gris suave para la incidencia y ámbar para su estado. Evita bordes de contenedor, divisores horizontales y sombras. Mantén visible el foco del teclado."
- **S5** "Inserta la sección de notas del segundo ejemplo justo antes del cierre de este aside."
- **S6** "Usa el ancho de 360 px como punto de partida para comprobar cuánto espacio conserva la conversación."
- **S7** "Vincula cada botón al formulario correspondiente. Abrir «Añadir nota interna» debe crear una anotación del equipo. Guardarla jamás debe enviar un mensaje a WhatsApp."
- **S8** "Aplica los permisos existentes de lectura y creación por separado para cada sección. Verifica la autorización en el servidor y muestra cada acción solo cuando corresponda."
- **S9** "Al guardar, conserva la conversación activa, actualiza la sección correspondiente y devuelve el foco al botón. Si falla, conserva lo escrito y permite reintentar."
- **S10** "Para estados vacíos usa «Sin incidencias abiertas» y «Aún no hay notas internas». Muestra el estado vacío solo al terminar la carga de datos autorizados."
- **S11** "Comprueba en el prototipo una conversación con incidencia y nota, otra vacía y una cuenta con acceso de solo lectura. Verifica que ambos botones muestren literalmente «+ Añadir», que funcionen con teclado y que el detalle sea accesible en móvil."

### Cadenas textuales que el panel debe mostrar

- Título de la sección principal: **«Detalle del contacto»**.
- Botones de alta: **«+ Añadir»** (texto visible; el `+` es decorativo y el nombre accesible es «Añadir incidencia» / «Añadir nota interna»).
- Estados vacíos: **«Sin incidencias abiertas»** y **«Aún no hay notas internas»**.
- Encabezados de sección: **«Incidencias»** y **«Notas internas»**.

---

## Tasks

> Ruta: `inline` = lo escribe el padre (ODD por defecto); `delegated` solo con una razón nombrada del Writer trigger (aquí no aplica: una sola unidad de comportamiento por commit).

### T1 — API: notas internas de la conversación (S3, S7, S8)
**Status**: done — commit `2248c5b`
**Route**: inline
**Spec**: S3, S7, S8
**Risk**: 3 (contrato nuevo de API, no modifica endpoints existentes)
**Notes**: `GET /api/conversations/:id/notes` (lectura) y `POST /api/conversations/:id/notes` (alta) sobre la tabla `notes` que ya existe. La nota NUNCA escribe en `messages` (buzones distintos: `notes` es interno, `messages` es WhatsApp).

### T2 — API: incidencias de la conversación + detalle del responsable (S3, S6, S8)
**Status**: done — commits `2248c5b` (rutas + función SQL) y `ebf0bbf` (el embed del cliente)
**Route**: inline
**Spec**: S3, S6, S8
**Risk**: 3 (extensión aditiva del detalle de conversación; el endpoint viejo de tickets vinculados no se toca)
**Notes**: `GET/POST /api/conversations/:id/incidents`. El alta reutiliza `createTicket` + `linkTicketToConversation`.

### T3 — Web: componente del panel (S1, S4, S5, S6, S7, S8, S9, S10)
**Status**: done — commit `97ce7fa`
**Route**: inline
**Spec**: S1, S4, S5, S6, S7, S8, S9, S10
**Risk**: 3 (la sección de tickets vinculados sale del hilo y pasa al panel; el resto del chat no cambia)

### T4 — Web: integración en la página del chat (S1, S2, S3, S9)
**Status**: done — commit `97ce7fa`
**Route**: inline
**Spec**: S1, S2, S3, S9
**Risk**: 3 (cambia el layout de la página del chat)

### T5 — Pruebas (S2, S3, S7, S8, S9, S10, S11)
**Status**: done — `apps/api/integration/conversation-incident.test.ts` (4 controles contra la base real), `apps/web/src/components/conversation/ConversationDetailPanel.test.tsx` (16 casos) y `apps/web/src/pages/ConversationDetailPage.test.tsx` (13 casos)
**Route**: inline
**Spec**: S2, S3, S7, S8, S9, S10, S11
**Risk**: none

### T6 — Documentación (S11)
**Status**: done — README (sección «El panel de detalle del chat», tabla de funciones, estructura), AGENTS.md (invariantes) y PRODUCT_SPEC.md (PD1-PD5)
**Route**: inline
**Spec**: S11
**Risk**: none

---

## Log

### L1 — Petición original (verbatim)

> Lee e implementa este prompt: /Users/bradrez/Downloads/Prompt-CRM-Tailwind.md

Y el prompt (verbatim, Prompt-CRM-Tailwind.md):

> Implementa el panel de detalle que acompaña al chat cuando hay una conversación abierta. Usa HTML semántico y Tailwind CSS para todo el estilo. Integra el marcado en los componentes del proyecto y reutiliza sus formularios, permisos y configuración de Tailwind. Los datos de los ejemplos son ficticios.

### L2 — Decisiones de diseño (2026-11-27)

- **Permisos por sección (S8)**: se usan SOLO claves que ya existen en el catálogo.
  - Incidencias: lectura `ticket.read`, alta `ticket.create`.
  - Notas internas: lectura `conversation.read`, alta `conversation.assign` (la clave que el catálogo llama «Responder conversaciones»: escribir en la conversación).
  - Las dos rutas de incidencias exigen además `conversation.read`: hay que poder abrir el chat para actuar sobre él. El detalle de lectura exige `conversation.read` + `ticket.read` (las dos, no una).
  - La verificación es del servidor, no del navegador: cada ruta llama `requirePermission`/`requireAllPermissions` y además comprueba el acceso a la conversación (`canAccessConversation`) y, para escribir una nota, la titularidad (`canWriteConversation`).
- **«Incidencias» = tickets vinculados a la conversación** (el vocabulario del producto llama «Tickets» a esos registros; la tabla `notes` del esquema es la que sí es «nota interna»).
- **Endpoints nuevos en vez de tocar los viejos**: `GET /api/conversations/:id/tickets` y `POST /api/conversations/:id/tickets` ya existen y los consume el hilo. Se añaden rutas propias (`/incidents`, `/notes`) para poder aplicar el permiso de lectura por sección sin cambiar el contrato de las existentes.
- **El alta de una incidencia es UNA transacción**: la nueva función SQL `create_conversation_incident` (migración `20251103000000_conversation_incident.sql`) inserta el ticket, su bitácora y el vínculo en el mismo paso, con el patrón de `append_outbound_message` y `reassign_conversation`. El id del ticket lo elige el cliente y se mantiene entre reintentos: un reintento devuelve el MISMO ticket en vez de abrir una segunda incidencia. El control de atomicidad vive en `apps/api/integration/conversation-incident.test.ts` (base real).
- **Una nota interna no puede terminar en WhatsApp por construcción**: la tabla `notes` es distinta de `messages`, y ninguna ruta escribe la primera desde la segunda. Se cubre con una prueba.
- **Móvil**: el panel es el mismo `aside`; en pantallas estrechas pasa a superposición (`fixed inset-0`) sobre el chat, que **no se desmonta**. Por eso el borrador y la posición de lectura sobreviven sin guardar ni restaurar nada a mano. Al abrirlo el foco entra al panel; al cerrarlo vuelve al botón «Detalle del contacto».
- **Estado vacío**: solo después de que termina la carga autorizada de esa sección; si la carga falla se muestra el error, nunca el vacío.
- **Sin bordes, divisores ni sombras** en el panel (S4): la separación es por espacio (`space-y-6`).

### L3 — Forecast

Líneas de código autorales estimadas: API ~430 (rutas + servicio + pruebas), Web ~640 (componente + integración + pruebas), docs ~120 → **~1190**. Se committea por unidades de trabajo de ~400 líneas; la estrategia de PR en cadena se decide con el usuario cuando pida el PR.

### L4 — Dos bugs preexistentes que el panel destapó (2026-11-28)

Al abrir el prototipo, la bandeja decía «Sin cliente» en los cien chats y el panel no mostraba ninguna incidencia. Ninguno de los dos era del panel:

- **El embed del cliente volvía bajo el nombre de la tabla.** El `select` pedía `contacts(id, whatsapp_number, name)` y PostgREST lo devolvió como `contacts`, mientras el tipo de la API y el del SPA declaran `contact`. Todo lo que leía `conversation.contact` recibía `undefined`. Ahora el embed va con alias (`contact:contacts(...)`) y la respuesta cumple el contrato que ya declaraban los dos lados.
- **El recurso embebido volvía como objeto, no como arreglo.** La relación es de N a 1, así que PostgREST entrega un objeto; el aplanado de `listLinkedTickets` solo sabía leer arreglos y devolvía una lista VACÍA contra la base real. Ahora se leen las dos formas (`firstEmbedded`).

El arreglo es del lado de la API: el contrato (`contact`) ya era el mismo en los dos lados, y lo que no cumplía era la implementación.

### L5 — Verificación en el prototipo (2026-11-28)

Stack local, datos sintéticos, sesión real en el navegador:

| Control | Resultado |
|---|---|
| Conversación con incidencia y nota | Las dos aparecen en el panel |
| Los dos botones | Texto visible literal «+ Añadir» (el nombre accesible es «Añadir incidencia» / «Añadir nota interna») |
| Ancho del panel en escritorio | 360 px |
| Móvil: abrir desde «Detalle del contacto» | El panel entra como superposición y el foco pasa a «Volver al chat» |
| Móvil: volver al chat | El borrador («Respuesta a medias») sigue escrito |
| Conversación vacía | «Sin incidencias abiertas» y «Aún no hay notas internas» |
| Teclado | Los botones y los formularios se recorren con el foco visible; al guardar, el foco vuelve al botón que abrió el formulario |

Capturas: `panel-escritorio.png` y `panel-movil.png` (fuera del repo; el prototipo corre contra el stack local).

### L6 — Comandos de verificación

```
pnpm --filter @crm/api typecheck        # limpio
pnpm --filter @crm/api test             # 464 casos en verde
pnpm --filter @crm/api test:integration # 4 controles del panel contra la base real
pnpm --filter @crm/web typecheck        # limpio
pnpm --filter @crm/web test             # 87 casos en verde
pnpm --filter @crm/web lint             # 24 warnings (la línea base), 0 errores
pnpm build                              # api + web
```

### L7 — Evaluación nativa (RDD)

`gentle-ai review assess --cwd <repo> --agent opencode --base-ref 6938ced --committed-only --json` → **medium**, `review_due: false` (`under_budget`). No se abrió revisión nativa: la evaluación nativa es la que decide, y esta candidata no está aún en la ventana de revisión. El slice sigue pendiente hasta que un commit posterior alcance el presupuesto.

Riesgo de la unidad (por línea): **3** — se agregan rutas nuevas y se corrige la clave del embed del cliente (`contacts` → `contact`, que es lo que el contrato ya declaraba). La verificación fue la del propio cambio: 464 casos de la API, 87 del web, 4 controles contra la base real y el prototipo en el navegador.

