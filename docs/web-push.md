# Notificaciones Web Push en ONANO Soporte

## Qué notifica

- Genera un evento al **insertar en Postgres un mensaje entrante de WhatsApp**. Usa el ID del mensaje ya deduplicado por el webhook de Twilio; las notas y los mensajes salientes no generan avisos.
- Si la conversación tiene responsable, solo recibe avisos el responsable vigente que conserve permiso de lectura. Si está sin asignar, reciben avisos los supervisores activos con permiso de lectura y reasignación que hayan activado un dispositivo. No altera las reglas de lectura del chat.
- El aviso del sistema no contiene nombre, teléfono, texto ni adjuntos. Al tocarlo se abre la conversación en el CRM y la API vuelve a exigir sesión y permisos.
- Cada navegador/dispositivo se activa desde **Mi perfil → Notificaciones**. El servicio no promete que el sistema operativo muestre una notificación en un instante específico. «Enviar prueba» confirma que el servicio push aceptó el aviso, no que el dispositivo lo mostró.
- En iPhone/iPad abre el CRM desde su icono después de **Compartir → Agregar a pantalla de inicio**. No lo actives desde una pestaña normal de Safari. Chrome/Edge y Safari de Mac usan la misma implementación. [Compatibilidad y condiciones de WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

- En Safari compatible, el servidor incluye un [aviso declarativo](https://webkit.org/blog/16535/meet-declarative-web-push/) que el sistema puede mostrar si el service worker no se ejecuta. Se conserva el formato anterior para otros navegadores. El enlace usa el origen de confianza configurado en `CRM_WEB_ORIGIN`.
- Si la prueba indica que la suscripción venció, pulsa **Activar notificaciones** otra vez. En iPhone, si el permiso está bloqueado, revisa **Ajustes → Notificaciones → ONANO Soporte** y cualquier modo de concentración activo.

## Activación de un ambiente

1. Aplica las migraciones normalmente: la de Web Push añade la cola y el registro de suscripciones, sin enviar notificaciones retroactivas.
2. Genera un par VAPID por ambiente y configura solo en el servicio **API** de Vercel. Desde un checkout con dependencias, la CLI puede ejecutarse con `pnpm --filter @crm/api exec web-push generate-vapid-keys`. La privada y el secreto del programador no deben guardarse en Git ni como variables del frontend. Mantén un par estable en producción: rotarlo exige volver a suscribir los dispositivos.
3. Configura estas variables en el servicio API:
   - `WEB_PUSH_VAPID_PUBLIC_KEY` y `WEB_PUSH_VAPID_PRIVATE_KEY`: par VAPID en Base64 URL-safe.
   - `WEB_PUSH_SUBJECT`: contacto VAPID, por ejemplo `mailto:soporte@example.com`.
   - `CRON_SECRET`: secreto aleatorio de al menos 32 caracteres para autorizar el despachador; no se usa para iniciar sesión en el CRM.
4. Configura un programador de confianza con `GET https://<origen-del-CRM>/api/push/dispatch` y cabecera `Authorization: Bearer <CRON_SECRET>`. Usa un intervalo corto (idealmente cada minuto) compatible con el plan contratado. No se añade un cron de Vercel en el repositorio para no imponer un plan o afectar un despliegue existente.
5. En un ambiente de prueba HTTPS, activa en Mi perfil y envía una prueba. En Safari móvil usa un iPhone/iPad físico con la web instalada; una emulación móvil de Chromium no prueba la entrega de Apple.

El webhook intenta despachar después de responder a Twilio. La cola persiste si el proceso termina antes de enviar; el programador recupera esa cola y los reintentos. Sin los secretos, la interfaz no ofrece activar notificaciones; sin un programador, el reintento no queda garantizado si no entra tráfico. No uses producción para enviar mensajes de prueba a clientes.

## Comprobaciones antes de activar en producción

- Con pestaña cerrada: WhatsApp nuevo y conversación existente, incluido un chat reabierto; prueba en Chrome/Edge, Safari Mac e iPhone instalado.
- Mensaje sin asignar llega a supervisores habilitados; mensaje asignado llega solo al titular. Cambiar responsable antes del despacho no notifica al anterior.
- Dos entregas de Twilio con el mismo SID no duplican la cola. Un proveedor temporalmente caído no impide recibir el mensaje. Suscripciones caducadas se depuran.
- Desactivar, cerrar sesión y cambiar de cuenta en el mismo navegador. Verificar que un aviso nunca revele datos privados y que el destino requiera acceso.
- El permiso denegado o no disponible muestra ayuda junto al botón sin repetir el aviso nativo.
