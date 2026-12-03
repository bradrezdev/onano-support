#!/usr/bin/env node
/**
 * La puerta de la FORMA del deploy.
 *
 * Un servicio de Vercel no puede emitir middleware, y renombrarlo a
 * `proxy.ts` no lo arregla (dentro de un service el proxy nunca se ejecuta).
 * El porqué, con su evidencia, está en `docs/despliegue-vercel.md`.
 *
 * Esta puerta mira el BUILD REAL y falla si:
 *   · no hay build que mirar (una puerta que no inspecciona nada no puede
 *     decir que todo esté bien),
 *   · el build emitió una función Edge (middleware o proxy), o
 *   · el build prerenderizó alguna ruta de `/api/*`.
 *
 * Es la puerta que habría puesto el deploy en rojo ANTES del push, en vez de
 * descubrirlo en la plataforma.
 *
 *   pnpm --filter @crm/api assert:deploy-shape
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nextDir = path.join(apiRoot, '.next')

const problems: string[] = []

function readJson(file: string, required: boolean): unknown | null {
  if (!existsSync(file)) {
    if (required) {
      problems.push(
        `No existe ${path.relative(apiRoot, file)}: no hay build que inspeccionar. ` +
          `Esta puerta no puede afirmar que el artefacto serve para un servicio de Vercel.`,
      )
    }
    return null
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    problems.push(`${path.relative(apiRoot, file)} no es JSON legible: ${String(error)}`)
    return null
  }
}

// 0 · Sin build no hay veredicto. La puerta falla abierta solo si nadie la mira;
//     que mire y no encuentre nada es un fallo, no un visto bueno.
if (!existsSync(nextDir)) {
  problems.push(
    `No existe ${path.relative(apiRoot, nextDir)}: la puerta necesita el build. ` +
      `Corre \`pnpm build\` antes de esta puerta.`,
  )
}

// 1 · El middleware (o proxy) no debe existir en el build.
const middlewareManifest = readJson(path.join(nextDir, 'server', 'middleware-manifest.json'), true)
if (middlewareManifest) {
  const manifest = middlewareManifest as {
    middleware?: Record<string, { entrypoint?: string; files?: string[] }>
    functions?: Record<string, { runtime?: string; entrypoint?: string; files?: string[] }>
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
  // La sección `functions` registra las funciones de route que se despliegan
  // por su cuenta. El discriminador es el RUNTIME declarado, y también los
  // archivos emitidos: en los builds de este repo la sección viene vacía
  // (`{}`), así que el control que de veras se ha probado es el del
  // manifiesto de middleware y el del directorio `server/edge`.
  for (const [key, entry] of Object.entries(manifest.functions ?? {})) {
    const files = [entry.entrypoint, ...(entry.files ?? [])].filter(Boolean) as string[]
    const edgeFiles = files.filter((f) => f.includes('server/edge/'))
    if (entry.runtime === 'edge' || edgeFiles.length > 0) {
      problems.push(
        `El build declaró la función "${key}"` +
          (entry.runtime ? ` con runtime "${entry.runtime}"` : '') +
          (edgeFiles.length > 0 ? ` y emitió ${edgeFiles.join(', ')}` : '') +
          `: una Edge function dentro de un servicio se rechaza al desplegar.`,
      )
    }
  }
}

// Una Edge function puede existir aunque el manifiesto no la mencione: con el
// middleware viejo, el build deja `server/edge/chunks` (comprobado).
if (existsSync(path.join(nextDir, 'server', 'edge'))) {
  problems.push(
    `El build tiene ${path.relative(apiRoot, path.join(nextDir, 'server', 'edge'))}: ` +
      `una función Edge dentro de un servicio se rechaza al desplegar.`,
  )
}

// 2 · Ninguna ruta de la API puede quedar prerenderizada: una prerender dentro
//     de un service devuelve el NOT_FOUND de la plataforma.
const prerenderManifest = readJson(path.join(nextDir, 'prerender-manifest.json'), true)
if (prerenderManifest) {
  const manifest = prerenderManifest as {
    routes?: Record<string, unknown>
    dynamicRoutes?: Record<string, unknown>
  }
  const prerendered = [
    ...Object.keys(manifest.routes ?? {}),
    ...Object.keys(manifest.dynamicRoutes ?? {}),
  ].filter((route) => route.startsWith('/api/'))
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
