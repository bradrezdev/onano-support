# Conversación viva de WhatsApp

El CRM recibe mensajes entrantes, pero no los envía (la API Key de Twilio no autentica) y la conversación no se actualiza sola: el agente tiene que recargar a mano para ver lo que acaba de llegar. Esta feature deja el ida y vuelta funcionando y la conversación viva. Rama: `feature/whatsapp-live-conversation`. Entrega: commits por unidad de trabajo en la rama (push/PR son decisión del dueño). Runner: `pnpm typecheck && pnpm test && pnpm lint && pnpm build`.

## Specs

S1 · "Ya pude recibir el mensaje pero ahora no pude enviar mensaje con Twilio: Twilio no pudo enviar el mensaje. Revisa el estado del remitente y los límites de la cuenta." → El envío saliente debe **volver a funcionar** cuando las credenciales de Twilio son válidas, y mientras no lo sean la app debe decir **cuál** es el fallo, no Uno genérico que culpa al remitente y a los límites de la cuenta. Aceptación: (a) con credenciales válidas, `POST /api/conversations/:id/messages` entrega el mensaje a WhatsApp y la fila queda con `twilio_sid` y `twilio_status`; (b) un fallo de autenticación de Twilio devuelve un código propio (`twilio_unauthorized`) cuyo mensaje habla de la credencial, no del remitente; (c) un fallo de remitente o de límites devuelve su propio código; (d) el error real de Twilio (código y mensaje) queda en el log del servidor, porque hoy se traga sin registrar.

S2 · "Revisa el estado del remitente y los límites de la cuenta." → El diagnóstico del remitente tiene que ser real y comprobable, no una instrucción al operador. Aceptación: el estado de la cuenta, del número y de las credenciales se puede leer con la API de Twilio; el resultado se documenta en `docs/twilio-setup.md`; la app distingue credencial inválida, remitente no registrado, límite de la cuenta y ventana de 24 h cerrada.

S3 · "la conversación no se actualiza en tiempo real" → Con un chat abierto, un mensaje entrante tiene que **aparecer sin recargar**. Aceptación: `ConversationDetailPage` refresca sola; el mensaje entrante nuevo se ve sin tocar nada; el estado de entrega de un mensaje saliente también se actualiza; un 403 (el agente perdió el chat) retira el historial de la pantalla, igual que hoy.

S4 · (derivada) El refresco en vivo pasa por la API del CRM, no por Supabase Realtime. Razón: el navegador no tiene credencial de datos y `anon`/`authenticated` **no tienen ningún privilegio** sobre `public.messages` ni `public.conversations` (verificado en la base de la nube); una suscripción `postgres_changes` desde el SPA no entregaría nada. Aceptación: cada refresco vuelve a comprobar sesión y permisos en el servidor; el SPA no abre ninguna conexión Realtime.

S5 · (derivada) La bandeja también es viva: una conversación nueva y los contadores de no leídos aparecen sin recargar. Aceptación: `InboxPage` refresca sola; la lista y sus contadores se actualizan.

S6 · (derivada) El refresco no castiga al servidor: pide solo lo nuevo. Aceptación: `GET /api/conversations/:id` acepta `?since=` y devuelve solo los mensajes posteriores al cursor; la conversación (estado, no leídos, titular) siempre viene completa; el navegador superpone una ventana de 60 s para también recoger cambios de estado de entrega.

## Tasks

T1 · S1, S2 · inline · hacer honesto el fallo de Twilio: registrar el error real, distinguir credencial / remitente / límites / ventana, y documentar el diagnóstico en `docs/twilio-setup.md`.
T2 · S1 · paso humano (o API autorizada) · dejar una API Key de Twilio que autentique en `apps/api/.env` y en las variables de Vercel: la clave actual (`SKe5faa3…`) **existe** en la cuenta pero su secreto no autentica (401/8001 en todas las rutas).
T3 · S4, S6 · inline · `GET /api/conversations/:id?since=` que devuelve solo lo nuevo, con su prueba.
T4 · S3, S4 · inline · hook de refresco en vivo + `ConversationDetailPage` en vivo, con su prueba.
T5 · S5 · inline · `InboxPage` en vivo, con su prueba.
T6 · S1, S2, S3, S4, S5, S6 · inline · verificar: typecheck, tests, lint, build; y actualizar `PRODUCT_SPEC.md` y `AGENTS.md` con lo que cambió.

## Log

L1 · 2026-12-03 · "Ya pude recibir el mensaje pero ahora no pude enviar mensaje con Twilio: Twilio no pudo enviar el mensaje. Revisa el estado del remitente y los límites de la cuenta.\n\nOtro detalle, la conversación no se actualiza en tiempo real."

L2 · 2026-12-03 · Diagnóstico del envío: la API Key de `apps/api/.env` (`<SID tapado>`, "ONANO Support CRM", creada 2026-12-03 23:30 UTC) **existe** en la cuenta, pero su par clave/secreto recibe `401` con código Twilio `8001` ("actor doesn't have any assertions") en todas las rutas, incluso en `GET /Accounts/{AC}.json`. El Auth Token de la misma cuenta responde `200`. Conclusión: el secreto no corresponde a la clave (copia/rotación), no es un problema del remitente ni de los límites. Por eso no hay **ningún** registro saliente en la cuenta de Twilio y las filas de `public.messages` quedan `direction='out'`, `twilio_status='failed'`, `twilio_sid=NULL`. El mensaje que ve el agente ("Revisa el estado del remitente y los límites de la cuenta") mandaba a investigar la causa equivocada: la app se tragaba el error de Twilio sin registrarlo ni distinguirlo.

L3 · 2026-12-03 · Diagnóstico del tiempo real: el SPA no tiene **ninguna** suscripción ni polling (cero `setInterval`, cero `EventSource`, cero `supabase.channel()`). `PRODUCT_SPEC.md` (requisito 11) y T14 de `odd/tasks/whatsapp-crm.md` lo dejaron diferido con la idea de `supabase.channel().on('postgres_changes')`. Ese plan ya no es ejecutable: el navegador no tiene credencial de datos y `anon`/`authenticated` no tienen privilegios sobre `public.messages`/`conversations`/`notes` (verificado con `information_schema.role_table_grants`: sin filas). La publicación `supabase_realtime` sí incluye `messages`, pero sin privilegios de lectura la suscripción no entregaría nada. Por eso la decisión es **polling por la API** (S4).
