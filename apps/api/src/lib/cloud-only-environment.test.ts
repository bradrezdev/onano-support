/**
 * Contrato del entorno "solo nube" (2026-12-03).
 *
 * El CRM tiene **una** base de datos: el proyecto de Supabase en la nube. El
 * stack local (Supabase CLI + Docker en la máquina) se eliminó, y con él la
 * posibilidad de tener una segunda copia del CRM con sus propias cuentas.
 *
 * Estas pruebas son ESTÁTICAS: leen los archivos del repo y fijan el
 * contrato. No arrancan Postgres ni Docker.
 *
 * Lo que se fija:
 *   · nada de código, script ni documento vivo nombra el stack local
 *     eliminado (su proyecto, su generador de entorno o sus `.env.stack`);
 *   · el puerto 54322 (el de la instancia efímera del CI) solo puede nombrarse
 *     en los archivos que son del CI;
 *   · las tres herramientas que **escriben** registros —la suite de
 *     integración, las E2E y la siembra sintética— exigen un destino local.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const REPO_ROOT = resolve(process.cwd(), '..', '..')

/** Qué se recorre: código, scripts, docs, workflows y los documentos raíz. */
const TARGETS = [
  'apps/api',
  'apps/web',
  'scripts',
  'docs',
  '.github',
  'AGENTS.md',
  'README.md',
  'PRODUCT_SPEC.md',
  'CLAUDE.md',
]

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  'playwright-report',
  'test-results',
  '.next',
  '.turbo',
])

/**
 * Los archivos que son de la instancia efímera del CI. Es el único lugar
 * donde tiene sentido nombrar su puerto o su proyecto.
 */
const CI_OWNED = [
  'scripts/ci/',
  '.github/workflows/',
  'supabase/ci/',
  // El ensayo de restauración reescribe el puerto de la configuración de la
  // efímera del CI (54322 → 54332) para levantar el destino.
  'apps/api/scripts/restore-rehearsal.ts',
]

/** Los archivos de prueba nombran estas cadenas para afirmar que NO están. */
const TEST_FILE = /\.test\.tsx?$/

/** Identificadores del stack local eliminado: no pueden volver al repo. */
const STACK_LOCAL_IDS = ['onano-support-dev', 'local-env.sh', '.env.stack']

/** El puerto de la instancia efímera del CI. */
const EPHEMERAL_PORT = '54322'

function repoPath(relativePath: string): string {
  return join(REPO_ROOT, relativePath)
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      walk(full, out)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

/** Los archivos vivos bajo los objetivos, con su ruta relativa al repo. */
function liveFiles(): string[] {
  const out: string[] = []
  for (const target of TARGETS) {
    const abs = repoPath(target)
    if (!existsSync(abs)) continue
    const files = statSync(abs).isFile() ? [abs] : walk(abs)
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).split(sep).join('/')
      if (TEST_FILE.test(rel)) continue
      out.push(rel)
    }
  }
  return out
}

describe('el entorno del CRM es solo la nube', () => {
  it('ningún archivo vivo nombra el stack local eliminado', () => {
    const ofensores: string[] = []
    for (const rel of liveFiles()) {
      const contenido = readFileSync(repoPath(rel), 'utf8')
      for (const id of STACK_LOCAL_IDS) {
        if (contenido.includes(id)) ofensores.push(`${rel} nombra ${id}`)
      }
    }
    expect(ofensores).toEqual([])
  })

  it('el puerto de la instancia efímera solo se nombra en los archivos del CI', () => {
    const ofensores: string[] = []
    for (const rel of liveFiles()) {
      if (CI_OWNED.some((prefix) => rel.startsWith(prefix))) continue
      if (readFileSync(repoPath(rel), 'utf8').includes(EPHEMERAL_PORT)) {
        ofensores.push(`${rel} nombra el puerto ${EPHEMERAL_PORT}`)
      }
    }
    expect(ofensores).toEqual([])
  })

  it('la suite de integración exige un destino local', () => {
    const guard = readFileSync(repoPath('apps/api/integration/global-setup.ts'), 'utf8')
    expect(guard).toContain('requireLocalTarget')
    const config = readFileSync(repoPath('apps/api/vitest.integration.config.ts'), 'utf8')
    expect(config).toContain('integration/global-setup.ts')
  })

  it('las E2E exigen una API sobre una instancia local', () => {
    const guard = readFileSync(repoPath('apps/web/e2e/global-setup.ts'), 'utf8')
    expect(guard).toContain('isLocalTarget')
    expect(guard).toContain('/api/health')
    const config = readFileSync(repoPath('apps/web/playwright.config.ts'), 'utf8')
    expect(config).toContain('global-setup')
  })

  it('la siembra sintética no se ejecuta contra el proyecto del CRM', () => {
    const seed = readFileSync(repoPath('apps/api/scripts/seed-synthetic.ts'), 'utf8')
    expect(seed).toContain('requireLocalTarget')
  })

  it('el DSN del operador vive fuera del repo y no en el stack eliminado', () => {
    for (const doc of ['AGENTS.md', 'README.md', 'docs/private-identity.md']) {
      const contenido = readFileSync(repoPath(doc), 'utf8')
      expect(contenido).toContain('.supabase-dev/whatsapp-crm/private-operator.cloud.env')
    }
  })
})
