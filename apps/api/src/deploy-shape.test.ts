import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * La FORMA del deploy.
 *
 * Un servicio de Vercel no puede emitir middleware, y renombrarlo a
 * `proxy.ts` tampoco lo arregla (dentro de un service el proxy nunca se
 * ejecuta). El porqué, con su evidencia, está en
 * `docs/despliegue-vercel.md`; aquí solo se fija la forma del repositorio.
 *
 * La puerta que lo verifica contra el BUILD real es
 * `apps/api/scripts/assert-no-edge-output.ts`.
 */

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcRoot = path.join(apiRoot, 'src')

/** Todos los archivos de código bajo `src/`. */
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full))
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

/**
 * Los comentarios se quitan antes de buscar: una mención a `requireUser(`
 * dentro de un comentario no es una llamada, y contarla como tal dejaría
 * pasar una ruta sin control de origen.
 *
 * El lector respeta strings y plantillas: un `/*` dentro de un literal abre
 * un comentario fantasma que podría BORRAR código (y con él, un handler).
 */
function stripComments(text: string): string {
  let out = ''
  let mode: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code'
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    const next = text[i + 1]
    if (mode === 'code') {
      if (ch === '/' && next === '/') { mode = 'line'; i += 2; continue }
      if (ch === '/' && next === '*') { mode = 'block'; i += 2; continue }
      if (ch === "'") { mode = 'sq'; out += ch; i++; continue }
      if (ch === '"') { mode = 'dq'; out += ch; i++; continue }
      if (ch === '`') { mode = 'tpl'; out += ch; i++; continue }
      out += ch
      i++
      continue
    }
    if (mode === 'line') {
      if (ch === '\n') { mode = 'code'; out += ch }
      i++
      continue
    }
    if (mode === 'block') {
      if (ch === '*' && next === '/') { mode = 'code'; i += 2; continue }
      i++
      continue
    }
    // Un literal: se copia tal cual, con sus escapes.
    out += ch
    if (ch === '\\') { out += next ?? ''; i += 2; continue }
    if ((mode === 'sq' && ch === "'") || (mode === 'dq' && ch === '"') || (mode === 'tpl' && ch === '`')) {
      mode = 'code'
    }
    i++
  }
  return out
}

/**
 * Las declaraciones de handler de un route handler, con su cuerpo.
 *
 * El cuerpo de un handler termina en el handler siguiente o en la siguiente
 * declaración `export` del archivo: un helper exportado más abajo NO es
 * parte del handler (si lo fuera, una llamada al guard dentro de ese helper
 * daría por guardado un handler que no lo llama).
 */
const HANDLER =
  /(?:export\s+(?:async\s+)?function\s+|export\s+const\s+|const\s+)(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)\s*(?==|\()/g

function handlers(text: string): { method: string; body: string }[] {
  const matches = [...text.matchAll(HANDLER)]
  const exports = [...text.matchAll(/^export\s/gm)].map((m) => m.index!)
  return matches.map((match, index) => {
    const start = match.index!
    const nextHandler = matches[index + 1]?.index ?? text.length
    const nextExport = exports.find((at) => at > start) ?? text.length
    return { method: match[1]!, body: text.slice(start, Math.min(nextHandler, nextExport)) }
  })
}

describe('deploy shape — el servicio api no emite middleware', () => {
  it('no existe src/middleware.ts', () => {
    expect(existsSync(path.join(srcRoot, 'middleware.ts'))).toBe(false)
    expect(existsSync(path.join(srcRoot, 'middleware.js'))).toBe(false)
  })

  it('no existe src/proxy.ts (dentro de un service el proxy nunca se ejecuta)', () => {
    expect(existsSync(path.join(srcRoot, 'proxy.ts'))).toBe(false)
    expect(existsSync(path.join(srcRoot, 'proxy.js'))).toBe(false)
  })

  it('ningún archivo de src declara el runtime edge', () => {
    const offenders = sourceFiles(srcRoot).filter((file) =>
      /runtime\s*[:=]\s*['"]edge['"]/.test(readFileSync(file, 'utf8')),
    )
    expect(offenders).toEqual([])
  })
})

describe('deploy shape — el Cache-Control viaja en la configuración', () => {
  it('next.config.ts declara no-store para /api/:path*', () => {
    const config = readFileSync(path.join(apiRoot, 'next.config.ts'), 'utf8')
    expect(config).toContain('/api/:path*')
    expect(config).toContain('no-store')
  })
})

/**
 * El guard de origen necesita la petición (el método). Si una ruta pide
 * permiso SIN pasar la `request`, el guard no puede decidir y la escritura
 * se queda sin control: por eso la puerta lo exige aquí, y no en una nota.
 */
describe('deploy shape — toda ruta que pide permiso pasa la petición', () => {
  it('ninguna llamada a require* se queda sin `request`', () => {
    const offenders: string[] = []
    const routes = sourceFiles(path.join(srcRoot, 'app')).filter((f) => f.endsWith('route.ts'))

    for (const file of routes) {
      const text = stripComments(readFileSync(file, 'utf8'))
      const calls = text.match(/require(?:User|Role|Permission|AllPermissions)\([^)]*\)/g) ?? []
      for (const call of calls) {
        if (!call.includes('request')) {
          offenders.push(`${path.relative(apiRoot, file)} → ${call.replace(/\s+/g, ' ')}`)
        }
      }
    }

    expect(offenders).toEqual([])
  })
})

/**
 * El middleware viejo cubría TODAS las rutas `/api/*` por su `matcher`,
 * independientemente del helper que llamaran. El guard nuevo vive en
 * `requireUser`: si un handler que muta no pasa por ahí, se queda sin
 * control de origen.
 *
 * El control es POR HANDLER, no por archivo: un `GET` guardado no convierte
 * en guardar al `POST` de al lado, y un handler declarado como
 * `export const POST = ...` cuenta igual que uno `export async function`.
 */
describe('deploy shape — toda mutación pasa por el guard de origen', () => {
  const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

  /**
   * Las exentas y el control que las respalda. Quitar ese control es quitar
   * la protección: por eso la puerta lo comprueba, y no solo la lista.
   */
  const EXENTAS: Record<string, RegExp> = {
    // Los webhooks los protege la FIRMA de Twilio (y nunca se omite).
    'app/api/webhooks/twilio/route.ts': /twilio\.validateRequest\(/,
    'app/api/webhooks/twilio/status/route.ts': /twilio\.validateRequest\(/,
    // Las rutas de identidad tienen su propio guard de origen.
    'app/api/identity/[action]/route.ts': /trustedOrigin\(/,
  }

  it('ningún handler que muta se queda fuera del guard sin estar exento', () => {
    const offenders: string[] = []
    const routes = sourceFiles(path.join(srcRoot, 'app')).filter((f) => f.endsWith('route.ts'))

    for (const file of routes) {
      const rel = path.relative(srcRoot, file).split(path.sep).join('/')
      if (rel in EXENTAS) continue

      const text = stripComments(readFileSync(file, 'utf8'))
      for (const handler of handlers(text)) {
        if (!MUTATING.has(handler.method)) continue
        if (!/require(?:User|Permission|Role|AllPermissions)\(/.test(handler.body)) {
          offenders.push(`${rel} → ${handler.method}`)
        }
      }
    }

    expect(offenders).toEqual([])
  })

  it('cada exenta conserva el control que la respalda', () => {
    const offenders: string[] = []
    for (const [rel, control] of Object.entries(EXENTAS)) {
      const file = path.join(srcRoot, rel)
      expect(existsSync(file)).toBe(true)
      if (!control.test(stripComments(readFileSync(file, 'utf8')))) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })
})
