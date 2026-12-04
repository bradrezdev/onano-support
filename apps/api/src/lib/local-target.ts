/**
 * ¿Es este destino una instancia local?
 *
 * El proyecto de Supabase en la nube es la base de datos real del CRM. Las
 * herramientas que **escriben** —la siembra sintética, la suite de
 * integración, las E2E— solo pueden correr contra una instancia desechable:
 * contra la nube dejarían datos de prueba en la base del producto.
 *
 * La API y la SPA consultan esta misma regla (la SPA la usa en sus E2E): una
 * definición por paquete, no dos que puedan divergir.
 *
 * Nada de esto lo importa una ruta de la API: es tooling, no aplicación.
 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0'])

export function hostOf(raw: string): string {
  try {
    const host = new URL(raw).hostname
    // `URL` conserva los corchetes del IPv6: `[::1]` no es `::1`.
    return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  } catch {
    return ''
  }
}

export function isLocalTarget(raw: string | undefined): boolean {
  if (!raw) return false
  return LOCAL_HOSTS.has(hostOf(raw))
}

/**
 * Falla el proceso si el destino no es local. El mensaje dice qué se niega y
 * por qué: un silencio dejaría la duda de si la operación ocurrió.
 */
export function requireLocalTarget(label: string, raw: string | undefined): void {
  if (!raw) {
    console.error(`FALLO: ${label} no está definida.`)
    process.exit(1)
  }
  const host = hostOf(raw)
  if (!LOCAL_HOSTS.has(host)) {
    console.error(`FALLO: ${label} apunta a ${host || '(URL inválida)'}, que no es una instancia local.`)
    console.error('Escribir en la base del CRM (el proyecto de la nube) no es una operación de prueba.')
    process.exit(1)
  }
}
