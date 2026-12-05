/**
 * Contrato de aislamiento del respaldo (PR #1).
 *
 * Estas pruebas son ESTÁTICAS: no arrancan Postgres ni Docker. Fijan el
 * contrato que el ensayo de restauración y su orquestador deben cumplir para
 * que la demostración no pueda pasar en falso:
 *
 *   · el ensayo no puede alcanzar el origen (ni por docker, ni por pg_dump,
 *     ni por una URL del origen incrustada);
 *   · la integridad se verifica ANTES de tocar el destino;
 *   · la prueba de desconexión es obligatoria: si la URL del origen no se
 *     puede resolver, el orquestador falla (no "pasa" por no comprobar);
 *   · el orquestador y el creador hablan del mismo destino, y el respaldo
 *     nace con permisos restrictivos.
 *
 * Leen los scripts del repo: `process.cwd()` es `apps/api` cuando corre
 * vitest, así que la raíz del repo está dos niveles arriba.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO_ROOT = resolve(process.cwd(), '..', '..')

function readRepoFile(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), 'utf8')
}

const RESTORE = readRepoFile('apps/api/scripts/restore-rehearsal.ts')
const CREATE = readRepoFile('apps/api/scripts/create-backup.ts')
const INTEGRITY = readRepoFile('apps/api/src/lib/backup-integrity.ts')
const WORKFLOW = readRepoFile('.github/workflows/backup-restore.yml')
const RESTART = readRepoFile('scripts/ci/restart-supabase-origin.sh')
const DOCS = readRepoFile('docs/respaldos.md')

describe('el ensayo de restauración no alcanza el origen', () => {
  it('no alcanza el origen: ni por docker, ni por pg_dump, ni por una URL incrustada', () => {
    // El ensayo toca el contenedor del DESTINO (para instalar el certificado
    // TLS del Postgres): lo que no puede es tocar el ORIGEN, que esta apagado
    // durante la restauracion.
    expect(RESTORE).not.toMatch(/pg_dump/)
    expect(RESTORE).not.toMatch(/onano-support-dev/)
    expect(RESTORE).not.toMatch(/ORIGIN_/)
    // Cada uso de docker habla con el contenedor del DESTINO (para instalar
    // el certificado TLS del Postgres): con el origen no se habla.
    const usos = RESTORE.match(/sh\(\s*'docker'[\s\S]{0,800}?\)/g) ?? []
    expect(usos.length).toBeGreaterThan(0)
    for (const uso of usos) {
      expect(uso).toContain('contenedorDestino')
      expect(uso).not.toMatch(/onano-support-ci|onano-support-dev/)
    }
  })

  it('publica el destino de la restauración en el entorno', () => {
    expect(RESTORE).toContain('process.env.SUPABASE_URL = restoreEnv.apiUrl')
    expect(RESTORE).toContain('process.env.DATABASE_URL = restoreEnv.dbUrl')
  })

  it('verifica la integridad antes de tocar el esquema del destino', () => {
    const integridad = RESTORE.indexOf('verifyBackupIntegrity(')
    // El paso de limpieza (el que toca el esquema del destino) va DESPUES de
    // la verificacion de integridad: un respaldo corrupto no puede tocar nada.
    const limpieza = RESTORE.indexOf(
      'drop schema if exists public cascade; drop schema if exists crm_identity cascade',
    )
    expect(integridad).toBeGreaterThan(-1)
    expect(limpieza).toBeGreaterThan(-1)
    expect(integridad).toBeLessThan(limpieza)
  })

  it('sube únicamente los archivos declarados en el manifiesto', () => {
    // Si el ensayo recorre el directorio de storage, un archivo extra (no
    // declarado) se restauraría en silencio: la verificación de integridad
    // debe señalarlo, no el recorrido.
    expect(RESTORE).not.toMatch(/readdirSync/)
  })

  it('conserva el puerto en el fallback de psql', () => {
    expect(RESTORE).toContain("'-p'")
  })

  it('aplica el volcado en una base de datos de prueba y compara los conteos', () => {
    expect(RESTORE).toMatch(/CREATE DATABASE/i)
    expect(RESTORE).toMatch(/DROP DATABASE/i)
    expect(RESTORE).toContain('tableCounts')
  })
})

describe('el respaldo lleva el esquema privado, y en el orden en que se puede aplicar', () => {
  it('el creador vuelca el esquema privado en dos archivos', () => {
    // La vista depende de `public.profiles` y el volcado de `public` depende
    // de una funcion del esquema privado: en un solo archivo no se aplicaria
    // ninguno de los dos.
    expect(CREATE).toContain('crm_identity-schema.sql')
    expect(CREATE).toContain('crm_identity-view.sql')
  })

  it('el ensayo aplica el esquema privado antes del volcado y la vista despues', () => {
    const esquema = RESTORE.indexOf("'-f', privateSchema")
    const volcado = RESTORE.indexOf("'-f', applyPath")
    const vista = RESTORE.indexOf("'-f', privateView")
    expect(esquema).toBeGreaterThan(-1)
    expect(volcado).toBeGreaterThan(esquema)
    expect(vista).toBeGreaterThan(volcado)
  })

  it('el ensayo deja el destino como una instancia nueva (esquemas y roles)', () => {
    // Los roles son de CLUSTER: sobreviven al `drop schema`, y sin dejarlos
    // caer el ensayo no se puede repetir sobre la misma instancia.
    expect(RESTORE).toContain('drop schema if exists crm_identity cascade')
    expect(RESTORE).toContain('drop role if exists')
  })

  it('el ensayo prepara el login dedicado con TLS verificado en el destino', () => {
    // Sin el runtime de identidad privada, `/api/me` responde 401 y la
    // restauracion no probaria que en la copia se puede entrar.
    expect(RESTORE).toContain('CRM_IDENTITY_DATABASE_URL')
    expect(RESTORE).toContain('CRM_DATABASE_CA_PEM')
  })
})

describe('la integridad del respaldo es una decisión, no una excepción', () => {
  it('compara el tamaño además del hash', () => {
    expect(INTEGRITY).toMatch(/entry\.size/)
  })

  it('rechaza un manifiesto sin archivos', () => {
    expect(INTEGRITY).toMatch(/files\.length === 0/)
  })

  it('detecta los archivos de storage que el manifiesto no declara', () => {
    expect(INTEGRITY).toMatch(/storage\//)
  })
})

describe('el job de CI no puede pasar en falso', () => {
  it('resuelve la URL del origen desde el entorno primero', () => {
    expect(WORKFLOW).toContain('ORIGIN_API="${SUPABASE_URL:-}"')
  })

  it('el curl al origen es obligatorio, no condicional', () => {
    expect(WORKFLOW).not.toMatch(/\[ -n "\$\{ORIGIN_API\}" \] && curl/)
    expect(WORKFLOW).toMatch(/if curl -s -o \/dev\/null/)
  })

  it('comprueba que el origen contestaba antes de detenerlo', () => {
    // Si la URL estuviera mal, el curl posterior fallaría por la URL y no
    // porque el origen estuviera apagado: la demostración sería vacua.
    expect(WORKFLOW).toMatch(/if ! curl -s -o \/dev\/null/)
  })

  it('falla cuando la URL del origen no se puede resolver', () => {
    expect(WORKFLOW).toMatch(/no se pudo resolver la URL del origen/i)
  })

  it('deriva los contenedores del origen de las mismas perillas que el creador', () => {
    // El origen es la instancia efímera del CI: su proyecto y su contenedor
    // se nombran, no se adivinan.
    expect(WORKFLOW).toContain('ORIGIN_PROJECT: onano-support-ci')
    expect(WORKFLOW).toContain('ORIGIN_DB_CONTAINER: supabase_db_onano-support-ci')
  })

  it('el respaldo nace de la salida del creador, no de un destino escrito a mano', () => {
    expect(WORKFLOW).toContain('scripts/create-backup.ts')
    expect(WORKFLOW).toContain('backup_dir=${BACKUP_DIR}')
  })

  it('delega la reanudación al script después del ensayo, aunque la restauración falle', () => {
    const restauracion = WORKFLOW.indexOf('- name: Restore from backup')
    const reinicio = WORKFLOW.indexOf('- name: Restart origin containers')
    expect(restauracion).toBeGreaterThan(-1)
    expect(reinicio).toBeGreaterThan(restauracion)

    const paso = WORKFLOW.slice(reinicio).split(/\n\s+- name: /, 1)[0]
    expect(paso).toMatch(/if: always\(\) && steps\.start_origin\.outcome == 'success'/)
    expect(paso).toMatch(/run: bash scripts\/ci\/restart-supabase-origin\.sh/)
  })

  it('arranca PostgreSQL antes que sus dependientes y verifica que el origen vuelva a responder', () => {
    expect(RESTART).toContain('docker exec "$db" pg_isready')
    expect(RESTART).toContain("docker inspect --format '{{.State.Running}}'")
    expect(RESTART).toMatch(/curl -fsS .*\/auth\/v1\/health/)

    const orden = [
      'docker start "$db" || fail',
      'wait_for db_ready || fail',
      'docker start "${services[@]}" || fail',
      'wait_for api_ready || fail',
      'echo "Origen reanudado:',
    ].map((sentencia) => RESTART.indexOf(sentencia))
    expect(orden.every((pos, i) => pos >= 0 && (i === 0 || pos > orden[i - 1]!))).toBe(true)
  })
})

describe('el job de CI demuestra lo mismo que la máquina', () => {
  it('siembra antes de respaldar', () => {
    const semilla = WORKFLOW.indexOf('Seed synthetic data')
    const respaldo = WORKFLOW.indexOf('Create backup')
    expect(semilla).toBeGreaterThan(-1)
    expect(respaldo).toBeGreaterThan(-1)
    expect(semilla).toBeLessThan(respaldo)
  })

  it('pasa el nombre real del contenedor del origen', () => {
    expect(WORKFLOW).toContain('ORIGIN_DB_CONTAINER: supabase_db_onano-support-ci')
  })

  it('resuelve la URL del origen desde el entorno', () => {
    expect(WORKFLOW).toContain('ORIGIN_API="${SUPABASE_URL:-}"')
  })
})

describe('el respaldo nace cerrado y sin secretos en el código', () => {
  it('no guarda una contraseña de muestra en el código fuente', () => {
    expect(CREATE).not.toMatch(/SAMPLE_PASSWORD\s*=\s*['"]/)
    expect(CREATE).toMatch(/randomBytes/)
  })

  it('escribe el manifiesto y los archivos con permisos restrictivos', () => {
    expect(CREATE).toContain('0o600')
    expect(CREATE).toContain('0o700')
  })

  it('no deja pasar un error de la cuenta ni del perfil de muestra', () => {
    expect(CREATE).toMatch(/no se pudo crear la cuenta de muestra/)
    expect(CREATE).toMatch(/no se pudo actualizar el perfil de la muestra/)
  })

  it('se niega a escribir en un directorio de respaldo que ya existe', () => {
    expect(CREATE).toMatch(/existsSync\(backupDir\)/)
  })

  it('registra el tipo de contenido de cada objeto guardado', () => {
    expect(CREATE).toContain('contentType')
  })

  it('valida el nombre del objeto antes de usarlo como ruta', () => {
    // El creador usa la misma regla que el consumidor del respaldo, y esa
    // regla tiene prueba unitaria propia.
    expect(CREATE).toContain('resolveStorageObjectPath')
  })

  it('exige verificación de certificado fuera de loopback', () => {
    expect(CREATE).not.toMatch(/rejectUnauthorized:\s*false/)
    expect(RESTORE).not.toMatch(/rejectUnauthorized:\s*false/)
  })
})

describe('el registro de los ensayos no se pierde cuando algo falla', () => {
  it('el registro vive en el directorio de respaldos', () => {
    expect(RESTORE).toContain('BACKUPS_DIR')
  })

  it('un error al escribir el registro no tapa el fallo original', () => {
    expect(RESTORE).toMatch(/catch/)
  })
})

describe('la documentación describe lo que el código hace', () => {
  it('describe el layout real de los objetos guardados', () => {
    expect(DOCS).toContain('storage/<ruta>')
    expect(DOCS).not.toContain('storage/<bucket>/')
  })

  it('describe la prueba de desconexión por URL', () => {
    expect(DOCS).toContain('docker ps')
    expect(DOCS).toContain('curl')
  })
})
