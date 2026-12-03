import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * La FORMA del deploy.
 *
 * El servicio `api` vive dentro de `services` de Vercel, y un servicio no
 * puede emitir middleware: la Edge Function se rechaza en la fase
 * "Deploying outputs" (Vercel Build Output API → Services → Constraints:
 * "Middleware is not supported inside a service" y "The Edge runtime is not
 * supported inside a service").
 *
 * Renombrar `middleware.ts` a `proxy.ts` NO lo arregla: dentro de un service
 * el proxy nunca se ejecuta (vercel/vercel#16915), así que el control de
 * seguridad se despliega sin correr. Un guard que no se ejecuta es peor que
 * no tener guard: por eso el guard de origen vive en la capa de auth.
 *
 * Estas pruebas fijan la forma del artefacto que se despliega. La puerta que
 * la verifica en CI sobre el build real es `scripts/assert-no-edge-output.ts`.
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
      const text = readFileSync(file, 'utf8')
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
 * El middleware viejo cubría TODAS las rutas `/api/*` por su matcher,
 * independientemente del helper que llamaran. El guard nuevo vive en
 * `requireUser`: si una ruta que muta no pasa por ahí, se queda sin control
 * de origen. Las exentas se nombran UNA POR UNA: los webhooks de Twilio (los
 * protege la firma) y las rutas de identidad (tienen su propio guard).
 */
describe('deploy shape — toda mutación pasa por el guard de origen', () => {
  const EXENTAS = [
    'app/api/webhooks/twilio/route.ts',
    'app/api/webhooks/twilio/status/route.ts',
    'app/api/identity/[action]/route.ts',
  ]

  it('ninguna ruta que muta se queda fuera del guard sin estar exenta', () => {
    const offenders: string[] = []
    const routes = sourceFiles(path.join(srcRoot, 'app')).filter((f) => f.endsWith('route.ts'))

    for (const file of routes) {
      const rel = path.relative(srcRoot, file).split(path.sep).join('/')
      if (EXENTAS.includes(rel)) continue

      const text = readFileSync(file, 'utf8')
      const muta = /export async function (POST|PATCH|PUT|DELETE)\b/.test(text)
      if (!muta) continue

      if (!/require(?:User|Permission|Role|AllPermissions)\(/.test(text)) offenders.push(rel)
    }

    expect(offenders).toEqual([])
  })

  it('las exentas siguen siendo las de siempre (una exenta nueva se nombra aquí)', () => {
    expect(EXENTAS).toHaveLength(3)
  })
})
