# Permisos efectivos y credenciales del proyecto de Supabase en la nube

Fecha del análisis: **2026-11-27**. Todo lo de aquí se midió en lectura.

> **Actualización 2026-11-30.** Este proyecto dejó de ser "el proyecto anterior en modo consulta": es **la base de datos del CRM**. Las credenciales viven en `apps/api/.env` (no en `.env.legacy`, que ya no existe) y el corte de identidad privada ya está aplicado. Lo que sigue describe los privilegios **medidos el 2026-11-27**, antes del corte: releerlos es trabajo del validador, no de este documento.

## 1 · Permisos efectivos del proyecto

Medido sobre el proyecto alojado, con la clave `service_role`, solo lectura:

| Superficie | Estado | Evidencia |
|---|---|---|
| Tablas de `public` para `anon` y `authenticated` | **Cerrada** | 0 tablas con `SELECT` para `anon`, 0 para `authenticated` |
| Políticas RLS en `public` | **Siguen existiendo** (22) | incluye `profiles self update` (UPDATE) y `profiles admin manage` (ALL) |
| Funciones propias de la app ejecutables por `PUBLIC` | **ABIERTAS: 9 de 9** | `resolve_permissions` (SECURITY DEFINER) tiene `=X/postgres` en `proacl` |
| Bucket `whatsapp-media` | privado, pero con **3 políticas de Storage** | `whatsapp-media authed upload/read/delete` → cualquier autenticado lee o borra adjuntos |
| `profiles.twilio_*` | columnas presentes, **0 filas con valores** | el token nunca se guardó por usuario |

Dos consecuencias que hay que entender bien:

1. **Lo que protege es el `GRANT`, no la política.** Las políticas `profiles self update` y `profiles admin manage` siguen ahí: si alguien vuelve a conceder `UPDATE` sobre `profiles` a `authenticated`, el hueco de autoedición de privilegios (E1) vuelve a abrirse solo. Por eso E1 revoca **y** borra las políticas.
2. **`resolve_permissions` ejecutable por `PUBLIC` es un agujero vivo en ese proyecto**: es `SECURITY DEFINER` y resuelve el keyring de **cualquier** perfil, así que hasta `anon` sin sesión puede pedirlo. Se cierra con las migraciones de E1 (`20251028000000` y `20251028000100`), que ese proyecto todavía **no** tiene aplicadas (su ledger llega a 21 migraciones, la última del 2026-10-26).

**Estado:** el proyecto anterior tiene cerrados los privilegios de tabla, pero **le faltan las migraciones de E1** (funciones por PUBLIC, bitácora, columnas `twilio_*`) **y las de PR #2** (políticas de Storage, autorización de conversaciones y adjuntos). Se aplican cuando ese proyecto vuelva a estar en uso.

## 2 · La copia con datos reales

La copia privada del historial recuperable (`crm_legacy_copy`) contiene lo que sobrevivió: **2 perfiles, 3 clientes, 3 tickets, 0 conversaciones, 0 mensajes, 0 adjuntos**.

Cómo está protegida:

| Medida | Estado |
|---|---|
| Puertos publicados al host | **ninguno** (`PortBindings` vacío): no se alcanza desde la red |
| Red | **propia** (`crm_legacy_copy_net`): no comparte red con el stack de desarrollo ni con ningún otro contenedor |
| `pg_hba.conf` | `trust` solo para socket local y loopback; **scram-sha-256** para cualquier otra conexión |
| Volumen | `crm_legacy_copy_data`, dedicado a esta copia |
| Permisos de los `.env` que la describen | `600` (antes `644`: cualquier usuario de la máquina podía leerlos) |

## 3 · Credenciales: evaluación por separado

### Twilio

| Pregunta | Respuesta con evidencia |
|---|---|
| ¿Hay un token vigente en el entorno? | **No**: `TWILIO_AUTH_TOKEN` está **vacío** en `apps/api/.env` y en `apps/api/.env.legacy` |
| ¿Se guardó alguna vez en la base? | **No**: `profiles` conserva las columnas `twilio_*` pero **0 filas** con valores |
| ¿Entró al repositorio? | **No**: 0 coincidencias del valor de ninguna credencial en todo el historial (todas las ramas) |
| ¿Quedó expuesto por una política de base de datos? | Las políticas de `profiles` **exponían las columnas** a cualquier autenticado, pero estaban **vacías**: no había nada que exponer |

**Veredicto:** con la evidencia disponible **no hay un token de Twilio vigente que haya podido quedar expuesto**. La rotación no está indicada por los datos. Si existe un token en la cuenta de Twilio que se usó en el pasado, su rotación es una decisión del operador y no se puede verificar desde este entorno. Lo que sí era real era el **riesgo estructural**: las columnas `twilio_auth_token` vivían en una tabla con política de lectura para cualquier autenticado. E1 las elimina.

### `service_role`

| Pregunta | Respuesta con evidencia |
|---|---|
| ¿Entró al repositorio? | **No**: 0 coincidencias en todo el historial |
| ¿Se guardó en la base? | **No**: es una clave de la plataforma, no una columna |
| ¿Quién podía leerla en esta máquina? | **Cualquier usuario del equipo**: los `.env` estaban en modo `644`. Corregido a `600` |
| ¿Es la clave que puede saltarse RLS? | **Sí**: con ella se leen y escriben TODAS las tablas, saltándose RLS y los `GRANT` |

**Veredicto:** el `service_role` es **la** credencial crítica de este proyecto (y la `DATABASE_URL` es el superusuario de Postgres, que es aún peor). No hay evidencia de que saliera del equipo, pero **la exposición es plausible**, así que su rotación es la prioridad cuando el proyecto alojado vuelva a estar en uso.

### Qué se sabe y qué no sobre el incidente de ese proyecto

- **La causa del cambio de esquema NO está confirmada.** La plataforma comunicó una restauración (PITR) de ese proyecto, pero eso **no prueba** quién vació el esquema ni por qué `public` volvió a mostrar 25 tablas. Lo único verificable por evidencia propia es el *cuándo* de las migraciones (ledger: 2026-10-20 a 2026-10-26) y la secuencia observada (24 tablas → 0 → 25). Cualquier atribución —a un PITR, a un vaciado o a una migración— es **una hipótesis, no una causa**, y así queda registrada.
- Por eso la evaluación de credenciales se hace **por credencial y por superficie**, sin apoyarse en la causa.

### Quién pudo leer cada credencial

| Credencial | ¿Alguien pudo leerla? | Evidencia | Hoy |
|---|---|---|---|
| `SUPABASE_SECRET_KEY` (`service_role`) | **Sí, plausible**: cualquiera con permiso de lectura sobre el archivo | el archivo estuvo en modo `644` mientras las dos credenciales convivían en él | `600` |
| Contraseña del superusuario de Postgres (`DATABASE_URL`) | **Sí, plausible**: el mismo archivo, la misma ventana | ídem | `600` |
| Token de Twilio | **No**: no hay token vigente en el entorno ni en la base | `TWILIO_AUTH_TOKEN` vacío, 0 filas con `twilio_*` | no aplica |

El alcance de esa ventana de `644` **no se limita a "los usuarios de la máquina"**: la máquina tiene una sola cuenta humana, así que el lector plausible es **cualquier proceso que corra como ese usuario** (agentes, extensiones del editor, scripts de `npm install`, tareas programadas). Por eso la exposición se califica de plausible aunque no haya un segundo usuario.

### ¿Entró al repositorio?

**No**, verificado sobre el historial completo (`git log -p --all`, todas las ramas): **0 ocurrencias** del valor de la clave `service_role` y **0** de la contraseña del superusuario. Esto pesa más de lo habitual porque **el repositorio es público** (`bradrezdev/onano-support`, `visibility: PUBLIC`): si un solo commit hubiera llevado una credencial, estaría expuesta al mundo desde el primer clon. El único `.env` versionado es `.env.example`, sin valores reales.

### Prioridad de rotación

1. **`SUPABASE_SECRET_KEY` (`service_role`)** — salta RLS y todos los `GRANT`: lee y escribe todas las tablas.
2. **Contraseña del superusuario de Postgres** — expone todo el servidor, incluido el vault.
3. Token de Twilio — solo si el operador confirma que existe uno vigente.

**Cómo y cuándo:** la rotación se hace desde el panel del proyecto (API keys y contraseña de base de datos) **cuando el proyecto alojado vuelva a usarse**; mientras tanto el entorno de desarrollo apunta al stack local y no usa esas credenciales. Desde este entorno **no se puede rotar**: falta `SUPABASE_ACCESS_TOKEN` y el proyecto está en modo consulta —**no se le escribe nunca**. Si se rota, hay que actualizar `apps/api/.env.legacy` en el mismo movimiento, o el entorno local queda apuntando a una credencial muerta.

**Prioridad recomendada:** `service_role` **antes** que el token de Twilio, y solo cuando el proyecto alojado vuelva a estar en uso (mientras tanto no se usa: el entorno de desarrollo apunta al stack local).

## 4 · Lo que NO es una exposición

- **Renombrar un archivo de entorno solo cambia la configuración local.** Mover `apps/api/.env` a `apps/api/.env.legacy` no le hace nada a la base del proyecto anterior: solo cambia qué configuración lee la app en esta máquina. La base se protege con `GRANT`/`REVOKE`, con las políticas de Storage y con el hecho de que al proyecto anterior no se le escribe nunca.
- El `publishable`/`anon` **no** es un secreto: viaja al navegador por diseño. Lo que importa es que no pueda leer nada.
