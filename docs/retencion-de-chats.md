# Historial de WhatsApp: propuesta de conservación de 30 días

El CRM guarda mensajes entrantes y salientes en `public.messages` (Postgres de Supabase), por conversación. Las filas contienen texto, fecha, identificador de Twilio y referencias a archivos. Los binarios enviados desde el CRM se guardan en el bucket privado `whatsapp-media`; los medios entrantes nativos se consultan en Twilio. Las notas internas (`public.notes`) y las incidencias, sus comentarios y bitácoras son registros separados. Un mensaje adjuntado como evidencia permanece en `public.messages`: su vínculo en `public.ticket_message_attachments` tiene `ON DELETE RESTRICT`, y el detalle de la incidencia lee el contenido desde esa fila.

Hoy no se elimina automáticamente el historial de WhatsApp a los 30 días. El `RETENTION_DAYS` existente regula una operación manual sobre archivos de evidencia, no el historial.

## Medir antes de cambiar la política

`supabase/operator/chat-retention-preview.sql` es de solo lectura y devuelve un corte de 720 horas (30 días) y cifras agregadas, sin mensajes ni identificadores de clientes. Ejecutar primero en una instancia de prueba desechable con todas las migraciones, como operador, con `psql -X -v ON_ERROR_STOP=1 -f supabase/operator/chat-retention-preview.sql`. No lo ejecuta la aplicación ni se programa como tarea.

Cada mensaje antiguo cuenta una vez: evidencia protegida, aviso pendiente en la cola, chat con mensajes no leídos, o candidato preliminar. Preservar provisionalmente un chat entero con no leídos evita asumir qué mensajes contribuyen al contador, que hoy es agregado por conversación. Las referencias de Storage se cuentan como referencias, no como archivos distintos ni espacio recuperable. «Candidato» no significa «listo para borrar».

## Antes de activar un borrado real

- Excluir siempre los mensajes adjuntados a incidencias y sus archivos. No eliminar conversaciones, clientes, notas, incidencias ni vínculos. Hacer que el historial habitual y la evidencia sigan siendo accesibles con sus permisos actuales.
- Conservar fuera del historial los identificadores de entrada (o sus huellas) para impedir que un reintento de Twilio resucite un mensaje purgado. La recepción y su deduplicación deben seguir siendo atómicas. Verificar que los avisos pendientes y las actualizaciones tardías de estado se manejen correctamente.
- Purgar en lotes pequeños y volver a verificar vínculos y no leídos dentro de la transacción. Coordinar con nuevas entradas y recalcular la vista previa y los no leídos sin ocultar mensajes recientes. Mantener la conversación y sus asignaciones incluso si queda sin mensajes. Conservar la lógica de 24 horas para responder por WhatsApp.
- Eliminar binarios locales por la API de Storage solo cuando ya no exista ninguna referencia, con reintentos y sin borrar archivos de evidencia. Las referencias de Twilio no representan espacio en Supabase Storage; cualquier limpieza en Twilio es una política distinta.
- Validar el corte exacto, los chats con evidencia, las notas, los adjuntos y la recepción de nuevos mensajes en una restauración aislada. Documentar cuánto tiempo siguen conservando datos los respaldos y acordar qué hacer con mensajes no leídos y evidencia antes de habilitar una tarea en producción.

Por ahora solo se añade la medición; no hay eliminación, cambios de visibilidad ni tarea automática.
