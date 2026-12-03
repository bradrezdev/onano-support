import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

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
 *
 * Para leer el código se usa el AST de TypeScript y NO expresiones
 * regulares: un regex no distingue un comentario de una cadena, y una puerta
 * que se puede engañar con un `/*` dentro de un literal no es una puerta.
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

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
}

/**
 * ¿La llamada es a `name` con la FORMA exigida?
 *
 * `member: true` exige una llamada a un miembro (`twilio.validateRequest`),
 * que es como se llama a la validación de la firma; `member: false` exige
 * una llamada a una función suelta (`trustedOrigin`). Aceptar cualquier
 * receptor dejaría pasar una función local que se llamara igual.
 */
function hasCall(node: ts.Node, name: string, member: boolean): boolean {
  let found = false
  const visit = (child: ts.Node) => {
    if (found) return
    if (ts.isCallExpression(child)) {
      const callee = child.expression
      if (member) {
        if (ts.isPropertyAccessExpression(callee) && callee.name.text === name) found = true
      } else if (ts.isIdentifier(callee) && callee.text === name) {
        found = true
      }
    }
    ts.forEachChild(child, visit)
  }
  ts.forEachChild(node, visit)
  return found
}

/** Las llamadas a un guard dentro de un handler. */
function guardCalls(node: ts.Node): ts.CallExpression[] {
  const calls: ts.CallExpression[] = []
  const visit = (child: ts.Node) => {
    if (ts.isCallExpression(child) && isGuardCall(child)) calls.push(child)
    ts.forEachChild(child, visit)
  }
  ts.forEachChild(node, visit)
  return calls
}

/** ¿La llamada le pasa la `request` como último argumento? */
function passesRequest(node: ts.Node, param: string | undefined): boolean {
  let found = false
  const visit = (child: ts.Node) => {
    if (found) return
    if (ts.isCallExpression(child) && isGuardCall(child)) {
      const last = child.arguments[child.arguments.length - 1]
      if (last && ts.isIdentifier(last) && last.text === param) found = true
    }
    ts.forEachChild(child, visit)
  }
  ts.forEachChild(node, visit)
  return found
}

const GUARDS = new Set(['requireUser', 'requirePermission', 'requireRole', 'requireAllPermissions'])
const METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function isGuardCall(call: ts.CallExpression): boolean {
  const callee = call.expression
  const name = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ''
  return GUARDS.has(name)
}

/**
 * Los handlers EXPORTADOS de un route handler, con su cuerpo y el nombre
 * del primer parámetro (la petición que llega).
 *
 * Se exportan tanto `export function POST()` como `export const POST = ...`
 * como `const POST = ...; export { POST }`: el AST lo dice sin adivinar. El
 * parámetro puede llamarse `_request`: lo que importa es que sea EL de la
 * petición, no que se llame exactamente `request`.
 */
function exportedHandlers(file: string): { method: string; node: ts.Node; request?: string }[] {
  const source = parse(file)
  const exported = new Set<string>()
  const declared = new Map<string, ts.Node>()

  for (const stmt of source.statements) {
    const isExported = ts.canHaveModifiers(stmt)
      ? ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      : false
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      declared.set(stmt.name.text, stmt)
      if (isExported) exported.add(stmt.name.text)
    }
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) {
          declared.set(d.name.text, d)
          if (isExported) exported.add(d.name.text)
        }
      }
    }
    if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const element of stmt.exportClause.elements) exported.add(element.name.text)
    }
  }

  return METHODS.filter((m) => exported.has(m))
    .map((method) => ({ method, node: declared.get(method)! }))
    .filter((h) => Boolean(h.node))
    .map((handler) => ({ ...handler, request: requestParam(handler.node) }))
}

/** El nombre del primer parámetro del handler: la petición que llega. */
function requestParam(node: ts.Node): string | undefined {
  const fn = ts.isVariableDeclaration(node) ? node.initializer : node
  if (!fn) return undefined
  const isFn =
    ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)
  if (!isFn) return undefined
  const first = fn.parameters[0]?.name
  return first && ts.isIdentifier(first) ? first.text : undefined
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
    const offenders: string[] = []
    const isEdge = (initializer: ts.Expression | undefined) =>
      initializer !== undefined && ts.isStringLiteral(initializer) && initializer.text === 'edge'

    for (const file of sourceFiles(srcRoot)) {
      const source = parse(file)
      const visit = (node: ts.Node) => {
        // Las DOS formas de declarar el runtime Edge:
        //   · `export const runtime = 'edge'` (declaración por ruta), y
        //   · `{ runtime: 'edge' }` (propiedad de objeto).
        // Con la segunda forma sola, la declaración por ruta se escapaba.
        if (
          ts.isPropertyAssignment(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === 'runtime' &&
          isEdge(node.initializer)
        ) {
          offenders.push(path.relative(apiRoot, file))
        }
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === 'runtime' &&
          isEdge(node.initializer)
        ) {
          offenders.push(path.relative(apiRoot, file))
        }
        ts.forEachChild(node, visit)
      }
      ts.forEachChild(source, visit)
    }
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
  it('ninguna llamada a require* se queda sin la petición del handler', () => {
    const offenders: string[] = []
    const routes = sourceFiles(path.join(srcRoot, 'app')).filter((f) => f.endsWith('route.ts'))

    for (const file of routes) {
      const rel = path.relative(apiRoot, file)
      for (const handler of exportedHandlers(file)) {
        const calls = guardCalls(handler.node)
        if (calls.length === 0) continue

        // Un handler cuyo primer parámetro no se puede identificar (o que no
        // lo tiene) no se salta: se marca. Un control que se salta lo que no
        // entiende es un control que no controla.
        if (!handler.request) {
          offenders.push(`${rel} → ${handler.method} (petición no identificable)`)
          continue
        }

        for (const call of calls) {
          const last = call.arguments[call.arguments.length - 1]
          if (!last || !ts.isIdentifier(last) || last.text !== handler.request) {
            offenders.push(`${rel} → ${handler.method}`)
          }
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
 * El control es POR HANDLER: un `GET` guardado no convierte en guardar al
 * `POST` de al lado, y un handler declarado como `export const POST = ...`
 * cuenta igual que uno `export async function POST`.
 */
describe('deploy shape — toda mutación pasa por el guard de origen', () => {
  /**
   * Las exentas y el control que las respalda. Quitar ese control es quitar
   * la protección: por eso la puerta lo comprueba, y no solo la lista.
   *
   * `member: true` exige la llamada a un miembro (`twilio.validateRequest`);
   * `member: false` exige la llamada a una función (`trustedOrigin`).
   */
  const EXENTAS: Record<string, { call: string; member: boolean }> = {
    // Los webhooks los protege la FIRMA de Twilio (y nunca se omite).
    'app/api/webhooks/twilio/route.ts': { call: 'validateRequest', member: true },
    'app/api/webhooks/twilio/status/route.ts': { call: 'validateRequest', member: true },
    // Las rutas de identidad tienen su propio guard de origen.
    'app/api/identity/[action]/route.ts': { call: 'trustedOrigin', member: false },
  }

  it('ningún handler que muta se queda fuera del guard sin estar exento', () => {
    const offenders: string[] = []
    const routes = sourceFiles(path.join(srcRoot, 'app')).filter((f) => f.endsWith('route.ts'))

    for (const file of routes) {
      const rel = path.relative(srcRoot, file).split(path.sep).join('/')
      if (rel in EXENTAS) continue

      for (const handler of exportedHandlers(file)) {
        if (!MUTATING.has(handler.method)) continue
        if (!passesRequest(handler.node, handler.request)) {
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
      if (!hasCall(parse(file), control.call, control.member)) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })
})
