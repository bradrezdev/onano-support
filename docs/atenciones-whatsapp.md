# Hilos de atención en WhatsApp

WhatsApp conserva un chat por cliente. El CRM distingue cada atención: su
responsable, periodo, mensajes, notas y vínculos con incidencias. Finalizar una
atención no envía nada al cliente ni cambia el estado de sus incidencias.

## Flujo

- **Soporte:** toma un hilo sin responsable y ve las incidencias pendientes del
  cliente. Al terminar, elige «Finalizar atención» y confirma. El hilo sale de
  la bandeja activa, pero conserva quién lo atendió. Si llega otro mensaje,
  entra en un hilo nuevo sin responsable; no hereda notas del anterior.
- **Supervisión:** ve la cola de hilos activos, quién atiende cada uno y puede
  reasignarlos o devolverlos a la cola. El historial conserva por separado
  las atenciones de distintos agentes y sus fechas.
- **Administración:** puede consultar el historial y la bitácora de quién tomó,
  transfirió o finalizó cada hilo, sin convertir el panel administrativo en
  otra bandeja de trabajo.
- **Ficha del cliente:** distingue atenciones activas y finalizadas, recientes
  primero. Solo muestra el contenido de hilos que el operador puede leer. Una
  nota interna histórica no pasa automáticamente al próximo responsable.

Ejemplo: si el cliente manda fotos de una caja después de que se finalizó su
atención, el mensaje abre un hilo nuevo. El agente verifica si corresponde a
la incidencia original y la vincula a la nueva atención; no crea una incidencia
duplicada ni cierra una que todavía espera evidencia.

## Criterios de aceptación

1. Una entrega nueva va al único hilo activo de ese cliente y canal, o crea uno
   sin responsable. Un reintento del mismo mensaje no crea ni reabre hilos.
2. Asignar, finalizar y recibir al mismo tiempo no pierde mensajes. Una
   finalización desde una vista desactualizada requiere revisar el hilo antes
   de reintentar. Los hilos finalizados son de solo lectura.
3. Cada hilo guarda su propio historial de mensajes, notas y responsables. Las
   incidencias y su evidencia siguen disponibles y no se copian ni cierran.
4. Los hilos finalizados no cuentan como carga activa ni como alertas sin leer.
   La búsqueda puede abrir un mensaje histórico si el rol permite leerlo.
5. La migración no borra ni reagrupa datos históricos. Verificar previamente
   que no haya más de un hilo activo por cliente y canal; un conflicto debe
   revisarse antes de imponer la restricción, no decidirse automáticamente.
