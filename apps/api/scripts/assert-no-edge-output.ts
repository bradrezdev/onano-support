#!/usr/bin/env node
/**
 * La puerta de la FORMA del deploy.
 *
 * El servicio `api` vive dentro de `services` de Vercel, y un servicio no
 * puede emitir middleware: la Edge Function se rechaza en la fase
 * "Deploying outputs" (Vercel Build Output API → Services → Constraints:
 * "Middleware is not supported inside a service" y "The Edge runtime is not
 * supported inside a service"). Renombrar `middleware.ts` a `proxy.ts` no lo
 * arregla: dentro de un service el proxy nunca se ejecuta
 * (vercel/vercel#16915).
 *
 * Esta puerta mira el BUILD REAL y falla si:
 *   · el build emitió una función Edge (middleware o proxy), o
 *   · el build prerenderizó alguna ruta de `/api/*`.
 *
 * Es la puerta que habría puesto el deploy en rojo ANTES del push, en vez de
 * descubrirlo en la plataforma.
 *
 *   pnpm --filter @crm/api exec tsx scripts/assert-no-edge-output.ts
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nextDir = path.join(apiRoot, '.next')

const problems: string[] = []

function readJson(file: string): unknown | null {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    problems.push(`${path.relative(apiRoot, file)} no es JSON legible: ${String(error)}`)
    return null
  }
}

// 1 · El middleware (o proxy) no debe existir en el build.
const middlewareManifest = readJson(path.join(nextDir, 'server', 'middleware-manifest.json'))
if (middlewareManifest) {
  const manifest = middlewareManifest as {
    middleware?: Record<string, { entrypoint?: string; files?: string[] }>
  }
  for (const [key, entry] of Object.entries(manifest.middleware ?? {})) {
    const files = [entry.entrypoint, ...(entry.files ?? [])].filter(Boolean) as string[]
    const edge = files.filter((f) => f.includes('server/edge/'))
    problems.push(
      edge.length > 0
        ? `El build emitió una función Edge para "${key}": ${edge.join(', ')}. ` +
          `Un servicio de Vercel no puede emitir middleware ni Edge: renombrarlo a proxy.ts ` +
          `tampoco sirve (dentro de un service el proxy nunca se ejecuta).`
        : `El build emitió middleware/proxy para "${key}": ${files.join(', ')}.`,
    )
  }
}

// 2 · Ninguna ruta de la API puede quedar prerenderizada: una prerender dentro
//     de un service devuelve el NOT_FOUND de la plataforma.
const prerenderManifest = readJson(path.join(nextDir, 'prerender-manifest.json'))
if (prerenderManifest) {
  const manifest = prerenderManifest as {
    routes?: Record<string, unknown>
    dynamicRoutes?: Record<string, unknown>
  }
  const prerendered = Object.keys(manifest.routes ?? {}).filter((route) => route.startsWith('/api/'))
  for (const route of prerendered) {
    problems.push(
      `La ruta "${route}" quedó prerenderizada. Una prerender function dentro de un ` +
        `service devuelve el NOT_FOUND de la plataforma: la API debe ser dinámica.`,
    )
  }
}

if (problems.length > 0) {
  console.error('FALLO · la forma del deploy no sirve para un servicio de Vercel:\n')
  for (const problem of problems) console.error(`  · ${problem}`)
  console.error('')
  process.exit(1)
}

console.log('OK · el build no emite funciones Edge ni prerenderiza rutas de /api/*.')
