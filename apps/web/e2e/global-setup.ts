/**
 * Guard de destino para las E2E.
 *
 * Las E2E autenticadas crean clientes, conversaciones y mensajes. En el CI
 * corren contra la API que el propio job levanta sobre la instancia efímera
 * (127.0.0.1). Con la nube como único entorno del CRM, una API apuntando al
 * proyecto de Supabase haría que la suite escribiera sobre la base real del
 * producto: aquí se detiene.
 *
 * La API es quien lo sabe: `/api/health` responde con la URL de Supabase que
 * usa. Si no se puede consultar, no hay destino que verificar y la corrida
 * sigue su curso (las pruebas fallarán solas si la API no está).
 *
 * La regla de "qué es local" es la misma que usa la API (`@localtarget`): una
 * definición, no dos que puedan divergir.
 */
import { isLocalTarget } from '@localtarget'

export default async function globalSetup(): Promise<void> {
  const api = process.env.E2E_API_URL ?? 'http://localhost:3000'
  let body: { supabase_url?: string } | undefined
  try {
    const res = await fetch(`${api}/api/health`, { signal: AbortSignal.timeout(10_000) })
    if (res.ok) body = (await res.json()) as { supabase_url?: string }
  } catch {
    console.warn(
      `[e2e] No se pudo consultar ${api}/api/health: la corrida sigue sin verificar el destino.`,
    )
    return
  }
  const url = body?.supabase_url
  if (!url) {
    console.warn('[e2e] /api/health no informó la URL de Supabase: no hay destino que verificar.')
    return
  }
  if (!isLocalTarget(url)) {
    console.error(`[e2e] FALLO: la API en ${api} usa ${url}, que no es una instancia local.`)
    console.error('Las E2E escriben registros reales: contra el proyecto del CRM no se ejecuta.')
    process.exit(1)
  }
}
