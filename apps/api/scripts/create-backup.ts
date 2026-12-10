/**
 * Crea un respaldo completo de la instancia de desarrollo en un directorio
 * del disco: esquema `public`, objetos del bucket `whatsapp-media` y un
 * manifiesto con hashes sha256.
 *
 * El respaldo es autocontenido: la restauración no necesita conectarse al
 * origen, solo leer los archivos de este directorio.
 *
 *   cd apps/api && pnpm exec tsx scripts/create-backup.ts
 *
 * Perillas:
 *   BACKUPS_DIR        · directorio donde se crean los respaldos.
 *   BACKUP_DIR         · directorio exacto de este respaldo (no se crea otro).
 *   ORIGIN_PROJECT     · id del proyecto del stack de origen (obligatorio).
 *   ORIGIN_DB_CONTAINER· contenedor de Postgres del origen (obligatorio).
 *   ORIGIN_STACK_DIR   · directorio del stack de origen (obligatorio).
 */
import 'dotenv/config'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, readFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'
import { resolveStorageObjectPath } from '../src/lib/backup-integrity'
import { hashPassword } from '../src/services/private-auth/crypto'

const REPO = process.cwd().endsWith('apps/api') ? process.cwd() : join(process.cwd(), 'apps/api')
const REPO_ROOT = join(REPO, '..', '..')
const BACKUPS_DIR = process.env.BACKUPS_DIR ?? join(homedir(), 'supabase-dev/backups')
/** Destino exacto de este respaldo; si viene vacío se genera uno con marca de tiempo. */
const BACKUP_DIR_OVERRIDE = process.env.BACKUP_DIR ?? ''
/**
 * El respaldo se crea sobre una instancia desechable: el creador saca el
 * volcado del contenedor de Postgres del origen. Sin saber cuál es ese
 * origen no hay nada que respaldar, y adivinarlo sería respaldar la base de
 * datos equivocada: las perillas del origen son obligatorias.
 */
const ORIGIN_PROJECT = process.env.ORIGIN_PROJECT ?? ''
const ORIGIN_STACK_DIR = process.env.ORIGIN_STACK_DIR ?? ''
const ORIGIN_DB_CONTAINER = process.env.ORIGIN_DB_CONTAINER ?? ''

if (!ORIGIN_PROJECT || !ORIGIN_STACK_DIR || !ORIGIN_DB_CONTAINER) {
  console.error(
    'FALLO: falta el origen del respaldo (ORIGIN_PROJECT, ORIGIN_STACK_DIR, ORIGIN_DB_CONTAINER).',
  )
  console.error('El respaldo se crea sobre una instancia desechable: la efímera del CI.')
  process.exit(2)
}

const DEV_API = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'
const DEV_KEY = process.env.SUPABASE_SECRET_KEY ?? ''
const DEV_DB = process.env.DATABASE_URL ?? ''

/**
 * Los esquemas PRIVADOS que viajan en el respaldo (solo DDL, ninguna fila).
 *
 * `crm_identity` es el caso: la tabla `public.profiles` lo referencia con
 * una clave foranea, y el respaldo lleva su esquema para que el volcado de
 * `public` se pueda aplicar en una base limpia.
 */
const PRIVATE_SCHEMAS = ['crm_identity']

/**
 * Los valores SINTETICOS con los que el ensayo rellena las columnas
 * obligatorias de las tablas que el volcado referencia y no lleva (la
 * identidad real viaja en otro respaldo: `backup-private-identity.sh`).
 *
 * Se declaran a mano porque las tablas tienen RESTRICCIONES que un valor
 * generico no cumple: `crm_identity.users` exige un correo con «@» (y sin
 * espacios) y un verificador con la forma exacta de Argon2id. Un valor mal
 * hecho haria fallar el ensayo por un motivo que no es el del ensayo.
 *
 * El valor puede usar `v` (el id referenciado), que es lo que hace unico al
 * valor: `crm_identity.users.email` tiene indice unico.
 */
const PLACEHOLDERS: Record<string, string> = {
  'crm_identity.users.email': "v::text || '@respaldo.invalid'",
  'crm_identity.users.password_hash':
    "'$argon2id$v=19$m=65536,t=3,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'",
}

const SAMPLE_EMAIL = 'backup.rehearsal@example.test'
const SAMPLE_BODY = 'Mensaje de muestra para el ensayo de respaldo.'
const SAMPLE_FILE_NAME = 'backup-rehearsal.txt'
const SAMPLE_FILE_CONTENT = 'Contenido de muestra del ensayo de respaldo.\nsegunda línea\n'

/** El respaldo contiene credenciales: el directorio se crea cerrado (700) y sus archivos en 600. */
const DIR_MODE = 0o700
const FILE_MODE = 0o600

function sh(cmd: string, args: string[], opts: { cwd?: string; quiet?: boolean } = {}): string {
  const out = execFileSync(cmd, args, {
    cwd: opts.cwd ?? REPO,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  })
  if (!opts.quiet) process.stdout.write(out)
  return out
}

function gitCommit(): string {
  try {
    return sh('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, quiet: true }).trim()
  } catch {
    return 'desconocido'
  }
}

function instanceId(): string {
  try {
    const configPath = join(ORIGIN_STACK_DIR, 'supabase/config.toml')
    if (existsSync(configPath)) {
      const config = readFileSync(configPath, 'utf8')
      const match = config.match(/^project_id\s*=\s*"([^"]+)"/m)
      if (match) return match[1]
    }
  } catch {
    // fallthrough
  }
  try {
    return new URL(DEV_API).hostname
  } catch {
    return 'desconocido'
  }
}

function fail(step: string, detail: string): never {
  console.error(`\nFALLO en ${step}: ${detail}`)
  process.exit(1)
}

/**
 * TLS: el Postgres local de Supabase NO lo soporta y rechaza la conexión si
 * se le pide ("The server does not support SSL connections"). Fuera de
 * loopback, el certificado se verifica: un intermediario no puede suplantar
 * el servidor ni inyectar un ledger de migraciones falso en el manifiesto.
 */
function sslFor(connectionString: string): false | { rejectUnauthorized: boolean } {
  const host = (() => {
    try {
      return new URL(connectionString).hostname
    } catch {
      return ''
    }
  })()
  if (['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(host)) return false
  return { rejectUnauthorized: true }
}

async function sql<T = unknown>(connectionString: string, text: string): Promise<T[]> {
  const pg = new Client({ connectionString, ssl: sslFor(connectionString) })
  await pg.connect()
  try {
    const res = await pg.query(text)
    return res.rows as T[]
  } finally {
    await pg.end()
  }
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function sha256Bytes(input: Buffer): string {
  return createHash('sha256').update(input).digest('hex')
}

/**
 * Contraseña de la cuenta de muestra: se genera al vuelo y NO vive en el
 * código. El manifiesto es el único lugar donde queda (es el artefacto que
 * permite recrear la cuenta en el destino).
 */
function generarPasswordMuestra(): string {
  // La política de contraseña del CRM: mayúscula, minúscula, número y símbolo.
  return `Bp1-${randomBytes(18).toString('base64url')}`
}

/**
 * Convierte el nombre de un objeto de Storage en una ruta dentro del
 * directorio `storage/`. Un nombre con segmentos `..` o una ruta absoluta
 * escribiría fuera del respaldo: se rechaza (misma regla que aplica el
 * consumidor del respaldo).
 */
function rutaDeObjeto(storageDir: string, objectName: string): string {
  const dest = resolveStorageObjectPath(storageDir, objectName)
  if (!dest) {
    fail('storage', `el nombre del objeto sale del directorio de respaldo: ${objectName}`)
  }
  return dest
}

function escribirArchivoCerrado(path: string, data: string | Buffer): void {
  writeFileSync(path, data, { mode: FILE_MODE })
  chmodSync(path, FILE_MODE)
}

function crearDirectorioCerrado(path: string): void {
  mkdirSync(path, { recursive: true, mode: DIR_MODE })
  chmodSync(path, DIR_MODE)
}

async function main() {
  if (!DEV_KEY || !DEV_DB) {
    fail('preparación', 'faltan SUPABASE_SECRET_KEY o DATABASE_URL del entorno de desarrollo')
  }

  // Marca de tiempo con milisegundos: dos respaldos en el mismo segundo no
  // pueden pisarse. Y nunca se escribe en un directorio que ya existe.
  const stamp = new Date().toISOString().replace(/[-:.]/g, '').replace('Z', '')
  const backupDir = BACKUP_DIR_OVERRIDE || join(BACKUPS_DIR, `backup-${stamp}`)
  if (existsSync(backupDir)) {
    fail('preparación', `el directorio de respaldo ya existe: ${backupDir}`)
  }
  const storageDir = join(backupDir, 'storage')
  crearDirectorioCerrado(backupDir)
  crearDirectorioCerrado(storageDir)

  const dev = createClient(DEV_API, DEV_KEY, { auth: { persistSession: false } })

  // ---------------------------------------------------------------- 1 · muestra
  console.log('== 1 · muestra sintética en el origen ==')
  // La cuenta de muestra vive en la identidad propia del CRM (`crm_identity`),
  // no en Supabase Auth: el respaldo tiene que poder devolver el acceso.
  const samplePassword = generarPasswordMuestra()
  const samplePhc = await hashPassword(samplePassword)
  const db = new Client({ connectionString: DEV_DB, ssl: sslFor(DEV_DB) })
  await db.connect()
  let sampleUserId = ''
  try {
    // La cuenta de muestra se REUSA si ya existe, y no se borra nunca: en
    // cuanto tiene un perfil, la FK `crm_profiles_identity_fk` (ON DELETE
    // RESTRICT) impide borrarla. Borrarla y volver a crearla solo funciona
    // la primera vez: el respaldo tiene que poder hacerse DOS veces sobre el
    // mismo origen (el orquestador local lo hace, y el CI lo hace sobre
    // una instancia efímera cada vez).
    const existente = await db.query<{ id: string }>(
      'select id from crm_identity.users where lower(email) = lower($1)',
      [SAMPLE_EMAIL],
    )
    if (existente.rows[0]) {
      sampleUserId = existente.rows[0].id
      await db.query(
        'update crm_identity.users set password_hash=$2, reset_digest=null, reset_expires_at=null where id=$1',
        [sampleUserId, samplePhc],
      )
    } else {
      const ins = await db.query<{ id: string }>(
        'insert into crm_identity.users (id,email,password_hash) values (gen_random_uuid(),$1,$2) returning id',
        [SAMPLE_EMAIL, samplePhc],
      )
      sampleUserId = ins.rows[0]!.id
    }
  } catch (e) {
    fail('preparación', `no se pudo crear la cuenta de muestra: ${(e as Error).message}`)
  }
  try {
    // El perfil se referencia a sí mismo en `created_by`: la muestra es la
    // primera cuenta y no hay nadie anterior a ella.
    await db.query(
      `insert into public.profiles (id,display_name,role,role_key,created_by)
       values ($1,'Backup Muestra','soporte','soporte',$1)
       on conflict (id) do update set display_name='Backup Muestra', role_key='soporte', role='soporte'`,
      [sampleUserId],
    )
  } catch (e) {
    fail('preparación', `no se pudo actualizar el perfil de la muestra: ${(e as Error).message}`)
  } finally {
    await db.end()
  }

  // El ensayo crea su propio cliente en el stack desechable. Reutilizar el
  // cliente semilla chocaría con su atención activa y alterar su chat haría
  // menos fiable la demostración de respaldo.
  const samplePhone = '+5255' + String(randomBytes(4).readUInt32BE() % 100_000_000).padStart(8, '0')
  const { data: contact, error: contactErr } = await dev
    .from('contacts')
    .insert({ whatsapp_number: samplePhone, name: 'Cliente de respaldo', country: 'MX' })
    .select('id, whatsapp_number, name, country')
    .single<{ id: string; whatsapp_number: string; name: string | null; country: string | null }>()
  if (contactErr) {
    fail('preparación', `no se pudo crear el cliente sintético de respaldo: ${contactErr.message}`)
  }

  const { data: chat, error: chatErr } = await dev
    .from('conversations')
    .insert({
      contact_id: contact.id,
      assigned_agent_id: sampleUserId,
      status: 'open',
      last_message_at: new Date().toISOString(),
      last_message_preview: SAMPLE_BODY,
      unread_count: 0,
    })
    .select('id')
    .single<{ id: string }>()
  if (chatErr) fail('preparación', `no se pudo crear el chat de muestra: ${chatErr.message}`)

  const { data: message, error: msgErr } = await dev
    .from('messages')
    .insert({ conversation_id: chat.id, direction: 'in', body: SAMPLE_BODY })
    .select('id')
    .single<{ id: string }>()
  if (msgErr) fail('preparación', `no se pudo crear el mensaje de muestra: ${msgErr.message}`)

  const { data: buckets, error: bucketsErr } = await dev.storage.listBuckets()
  if (bucketsErr) {
    fail('preparación', `no se pudieron listar los buckets: ${bucketsErr.message}`)
  }
  if (!buckets?.some((b) => b.name === 'whatsapp-media')) {
    fail('preparación', 'no existe el bucket whatsapp-media en el entorno de desarrollo')
  }
  const filePath = `muestra/${SAMPLE_FILE_NAME}`
  const { error: upErr } = await dev.storage
    .from('whatsapp-media')
    .upload(filePath, SAMPLE_FILE_CONTENT, { contentType: 'text/plain', upsert: true })
  if (upErr) fail('preparación', `no se pudo subir el archivo de muestra: ${upErr.message}`)

  console.log(`   cuenta=${SAMPLE_EMAIL} chat=${chat.id} mensaje=${message.id} archivo=${filePath}`)

  // ---------------------------------------------------------------- 2 · volcado
  console.log('== 2 · volcado del esquema public ==')
  const dumpPath = join(backupDir, 'public.sql')
  try {
    sh(
      'docker',
      [
        'exec',
        ORIGIN_DB_CONTAINER,
        'pg_dump',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '--format=plain',
        '--schema=public',
        // El volcado es de ESQUEMA y DATOS. Los privilegios no viajan: los
        // fija el repo (las migraciones), que es su fuente de verdad, y los
        // `GRANT` del origen pertenecen a roles del cluster donde se crearon
        // (supabase_admin y compañía), fuera del alcance de un respaldo.
        '--no-privileges',
        '--file=/tmp/backup-public.sql',
      ],
      { quiet: true },
    )
    sh('docker', ['cp', `${ORIGIN_DB_CONTAINER}:/tmp/backup-public.sql`, dumpPath], { quiet: true })
    sh('docker', ['exec', ORIGIN_DB_CONTAINER, 'rm', '-f', '/tmp/backup-public.sql'], { quiet: true })
  } catch (e) {
    fail('volcado', `pg_dump falló: ${(e as Error).message}`)
  }
  if (!existsSync(dumpPath)) fail('volcado', `no se creó el volcado ${dumpPath}`)
  chmodSync(dumpPath, FILE_MODE)

  // El ESQUEMA del esquema privado viaja con el respaldo, sin filas.
  //
  // Por que: desde 20261202000000_private_profiles_identity_fk.sql la tabla
  // `public.profiles` lleva un disparador que llama a
  // `crm_identity.revoke_on_deactivation()`. Un volcado solo de `public` no
  // puede aplicarse en una base limpia: el disparador no encuentra su
  // funcion. El esquema privado viaja en sus propios archivos, SOLO como DDL:
  // ninguna fila (y por lo tanto ningun verificador) sale de aqui, y los
  // privilegios tampoco (los fija el repo, que es su fuente de verdad).
  //
  // Y viaja en DOS archivos porque las dependencias van en circulo:
  //
  //   · el volcado de `public` necesita la FUNCION `crm_identity.revoke_on_deactivation`
  //     (el disparador de `public.profiles` la llama);
  //   · la VISTA `crm_identity.active_profiles` necesita la TABLA `public.profiles`.
  //
  // Por eso la vista va aparte: primero el esquema privado (sin la vista),
  // despues el volcado de `public`, y al final la vista (que ya tiene su
  // tabla). En un solo archivo el ensayo no podria aplicar ninguno de los dos.
  const privateSchemaPath = join(backupDir, 'crm_identity-schema.sql')
  const privateViewPath = join(backupDir, 'crm_identity-view.sql')
  const volcarEsquemaPrivado = (archivo: string, extra: string[]): void => {
    const remoto = `/tmp/${archivo}`
    try {
      sh(
        'docker',
        [
          'exec',
          ORIGIN_DB_CONTAINER,
          'pg_dump',
          '-U',
          'postgres',
          '-d',
          'postgres',
          '--format=plain',
          '--schema=crm_identity',
          '--schema-only',
          '--no-privileges',
          ...extra,
          `--file=${remoto}`,
        ],
        { quiet: true },
      )
      sh('docker', ['cp', `${ORIGIN_DB_CONTAINER}:${remoto}`, join(backupDir, archivo)], { quiet: true })
      sh('docker', ['exec', ORIGIN_DB_CONTAINER, 'rm', '-f', remoto], { quiet: true })
    } catch (e) {
      fail('volcado', `no se pudo volcar el esquema privado (${archivo}): ${(e as Error).message}`)
    }
  }
  volcarEsquemaPrivado('crm_identity-schema.sql', ['-T', 'crm_identity.active_profiles'])
  volcarEsquemaPrivado('crm_identity-view.sql', ['-t', 'crm_identity.active_profiles'])
  if (!existsSync(privateSchemaPath)) fail('volcado', `no se creó el esquema privado ${privateSchemaPath}`)
  if (!existsSync(privateViewPath)) fail('volcado', `no se creó la vista del esquema privado ${privateViewPath}`)
  chmodSync(privateSchemaPath, FILE_MODE)
  chmodSync(privateViewPath, FILE_MODE)

  // La identidad de la muestra viaja APARTE del volcado de `public`: el
  // respaldo público no lleva credenciales de nadie. Este archivo contiene
  // solo la cuenta sintética de muestra, para que el ensayo pueda probar que
  // el acceso se devuelve. El respaldo completo de identidades lo produce
  // `scripts/dev/backup-private-identity.sh`.
  const identityPath = join(backupDir, 'identity-sample.sql')
  writeFileSync(
    identityPath,
    [
      '-- Cuenta sintética de muestra: identidad privada del CRM.',
      `insert into crm_identity.users (id,email,password_hash) values ('${sampleUserId}','${SAMPLE_EMAIL}','${samplePhc}') on conflict (id) do nothing;`,
      '',
    ].join('\n'),
    { mode: FILE_MODE },
  )
  chmodSync(identityPath, FILE_MODE)

  // ---------------------------------------------------------------- 3 · objetos de Storage
  console.log('== 3 · objetos del bucket whatsapp-media ==')
  // El esquema `storage` no está expuesto por PostgREST en la config local,
  // así que listamos los objetos directamente desde Postgres del contenedor.
  // El tipo de contenido se lee de `metadata.mimetype`: un archivo de
  // WhatsApp que no es texto tiene que volver con SU tipo, no con text/plain.
  let objectRows: Array<{ name: string; contentType: string | null }> = []
  try {
    const out = sh(
      'docker',
      [
        'exec',
        ORIGIN_DB_CONTAINER,
        'psql',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-tAc',
        "select name, coalesce(metadata->>'mimetype', '') from storage.objects where bucket_id = 'whatsapp-media'",
      ],
      { quiet: true },
    )
    objectRows = out
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, mimetype = ''] = line.split('|')
        return { name: name ?? '', contentType: mimetype || null }
      })
      .filter((obj) => obj.name.length > 0)
  } catch (e) {
    fail('storage', `no se pudo listar objetos: ${(e as Error).message}`)
  }
  for (const obj of objectRows) {
    const { data: downloaded, error: downErr } = await dev.storage
      .from('whatsapp-media')
      .download(obj.name)
    if (downErr || !downloaded) {
      fail('storage', `no se pudo descargar ${obj.name}: ${downErr?.message ?? 'sin datos'}`)
    }
    const bytes = Buffer.from(await downloaded.arrayBuffer())
    const dest = rutaDeObjeto(storageDir, obj.name)
    crearDirectorioCerrado(join(dest, '..'))
    escribirArchivoCerrado(dest, bytes)
    console.log(`   ${obj.name} (${bytes.length} bytes, ${obj.contentType ?? 'sin tipo'})`)
  }
  if (objectRows.length === 0) {
    console.log('   (bucket vacío)')
  }

  // ---------------------------------------------------------------- 4 · manifiesto
  console.log('== 4 · manifiesto ==')
  const ledger = await sql<{ filename: string; applied_at: string }>(
    DEV_DB,
    `select filename, applied_at from public.schema_migrations order by filename`,
  )

  // Extensiones que el esquema público necesita: `pg_dump --schema=public`
  // NO las incluye (son objetos de base, no de esquema), así que sin esta
  // lista el volcado no se puede aplicar en una base limpia.
  const extensionRows = await sql<{ extname: string }>(
    DEV_DB,
    `select extname from pg_extension where extname <> 'plpgsql' order by extname`,
  )
  const extensions = extensionRows.map((row) => row.extname)

  // Filas por tabla del esquema volcado: es lo que permite comprobar que el
  // dump contiene los datos y no solo el esquema.
  const tableRows = await sql<{ table_name: string }>(
    DEV_DB,
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'
      order by table_name`,
  )
  const tableCounts: Array<{ table: string; rows: number }> = []
  for (const row of tableRows) {
    const identifier = `"${row.table_name.replace(/"/g, '""')}"`
    const counted = await sql<{ total: string }>(
      DEV_DB,
      `select count(*)::text as total from public.${identifier}`,
    )
    tableCounts.push({ table: row.table_name, rows: Number(counted[0]?.total ?? 0) })
  }

  // Claves foráneas del esquema `public` que apuntan FUERA de `public` (en
  // Supabase, `auth.users` lo administra GoTrue y no está en el respaldo).
  // Sin esta lista el volcado no se puede aplicar en una base limpia.
  const dependencyRows = await sql<{
    schema_name: string
    table_name: string
    ref_column: string
    ref_type: string
    from_schema: string
    from_table: string
    from_column: string
    required_columns: Array<{ column: string; type: string }>
  }>(
    DEV_DB,
    `select n2.nspname as schema_name,
            c2.relname as table_name,
            a_ref.attname as ref_column,
            format_type(a_ref.atttypid, a_ref.atttypmod) as ref_type,
            n1.nspname as from_schema,
            c1.relname as from_table,
            a_from.attname as from_column,
            coalesce((
              select json_agg(
                       json_build_object('column', a.attname,
                                         'type', format_type(a.atttypid, a.atttypmod))
                       order by a.attnum)
                from pg_attribute a
               where a.attrelid = c2.oid
                 and a.attnum > 0
                 and not a.attisdropped
                 and a.attnotnull
                 and a.attname <> a_ref.attname
                 and not exists (
                       select 1 from pg_attrdef d
                        where d.adrelid = a.attrelid and d.adnum = a.attnum)
            ), '[]'::json) as required_columns
       from pg_constraint c
       join pg_class c1 on c1.oid = c.conrelid
       join pg_namespace n1 on n1.oid = c1.relnamespace
       join pg_class c2 on c2.oid = c.confrelid
       join pg_namespace n2 on n2.oid = c2.relnamespace
       join lateral unnest(c.conkey, c.confkey) with ordinality
            as k(con_attnum, ref_attnum, ord) on true
       join pg_attribute a_ref
            on a_ref.attrelid = c2.oid and a_ref.attnum = k.ref_attnum
       join pg_attribute a_from
            on a_from.attrelid = c1.oid and a_from.attnum = k.con_attnum
      where c.contype = 'f'
        and n1.nspname = 'public'
        and n2.nspname <> 'public'
      order by n2.nspname, c2.relname, k.ord`,
  )
  const externalDependencies = dependencyRows.map((row) => ({
    schema: row.schema_name,
    table: row.table_name,
    column: row.ref_column,
    type: row.ref_type,
    fromSchema: row.from_schema,
    fromTable: row.from_table,
    fromColumn: row.from_column,
    // El esquema privado viaja en el respaldo: la tabla referenciada es la
    // real, no una tabla de mentira, y el relleno tiene que completar sus
    // columnas obligatorias.
    carriedByBackup: PRIVATE_SCHEMAS.includes(row.schema_name),
    required: (row.required_columns ?? []).map((r: { column: string; type: string }) => ({
      column: r.column,
      type: r.type,
      placeholder: PLACEHOLDERS[`${row.schema_name}.${row.table_name}.${r.column}`],
    })),
  }))

  const files: Array<{ path: string; size: number; sha256: string; contentType?: string }> = []
  files.push({ path: 'public.sql', size: readFileSync(dumpPath).length, sha256: sha256File(dumpPath) })
  files.push({
    path: 'crm_identity-schema.sql',
    size: readFileSync(privateSchemaPath).length,
    sha256: sha256File(privateSchemaPath),
  })
  files.push({
    path: 'crm_identity-view.sql',
    size: readFileSync(privateViewPath).length,
    sha256: sha256File(privateViewPath),
  })
  files.push({
    path: 'identity-sample.sql',
    size: readFileSync(identityPath).length,
    sha256: sha256File(identityPath),
  })
  for (const obj of objectRows) {
    const dest = rutaDeObjeto(storageDir, obj.name)
    const bytes = readFileSync(dest)
    files.push({
      path: `storage/${obj.name}`,
      size: bytes.length,
      sha256: sha256Bytes(bytes),
      contentType: obj.contentType ?? undefined,
    })
  }

  const manifest = {
    instanceId: instanceId(),
    commit: gitCommit(),
    date: new Date().toISOString(),
    migrations: ledger.map((l) => ({ filename: l.filename, applied_at: l.applied_at })),
    account: { id: sampleUserId, email: SAMPLE_EMAIL, password: samplePassword },
    contact: {
      id: contact.id,
      whatsapp_number: contact.whatsapp_number,
      name: contact.name,
      country: contact.country,
    },
    conversation: { id: chat.id, body: SAMPLE_BODY },
    message: { id: message.id },
    attachment: { path: filePath },
    extensions,
    tableCounts,
    externalDependencies,
    files,
  }

  const manifestPath = join(backupDir, 'manifest.json')
  escribirArchivoCerrado(manifestPath, JSON.stringify(manifest, null, 2))

  console.log(`   respaldo=${backupDir}`)
  console.log(`   manifiesto=${manifestPath}`)
  console.log(`   archivos=${files.length}`)
  console.log(`   tablas=${tableCounts.length} extensiones=${extensions.length}`)
  console.log(backupDir)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
