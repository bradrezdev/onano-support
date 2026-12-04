/**
 * Guard de destino de la suite de integración.
 *
 * Estas pruebas necesitan una base real: crean clientes, conversaciones,
 * tickets y adjuntos. En el CI corren contra la instancia efímera del
 * runner (127.0.0.1). Con la nube como único entorno del CRM, un
 * `DATABASE_URL` apuntando al proyecto de Supabase significaría que la
 * suite escribe sobre la base real del producto: aquí se detiene, con un
 * mensaje claro, en vez de dejar que la suite se salte en silencio.
 *
 * Sin `DATABASE_URL` no hay nada que ejecutar: cada archivo decide con su
 * propio `describe.skip`.
 */
import { requireLocalTarget } from '@/lib/local-target'

export default function setup(): void {
  const raw = process.env.DATABASE_URL
  if (!raw) {
    console.warn('[integración] Sin DATABASE_URL: las pruebas que la necesitan se saltan.')
    return
  }
  requireLocalTarget('DATABASE_URL', raw)
}
