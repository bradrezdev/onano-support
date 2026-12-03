import { NextResponse } from 'next/server'
import { connection } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * GET /api/health — smoke check.
 * Returns `{ ok: true }` when the server can reach Supabase (or at least
 * parse the env). Used by `pnpm dev` scripts to confirm the backend boots.
 *
 * `connection()` no es decorativo: con `cacheComponents`, un GET Route
 * Handler se prerenderiza en el build si no toca datos de runtime, y un
 * health check prerenderizado miente dos veces — su `time` queda congelado
 * en el momento del build y su código de estado queda horneado (con el
 * entorno del build, no con el del servidor). `connection()` espera a una
 * petición real, así que lo que responde es el estado de AHORA.
 */
export async function GET() {
  await connection()

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY

  if (!url || !key) {
    return NextResponse.json(
      {
        ok: false,
        error: 'missing_env',
        // QUÉ variable falta, no "una de estas dos": un mensaje ambiguo manda
        // a quien está de guardia a comparar nombres en el panel.
        detail: !url ? 'NEXT_PUBLIC_SUPABASE_URL not set' : 'SUPABASE_SECRET_KEY not set',
      },
      { status: 500 },
    )
  }

  // Touch the admin client so missing/garbled env surfaces here instead of
  // crashing the first authenticated request.
  try {
    createSupabaseAdminClient()
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: 'supabase_init_failed', detail: (err as Error).message },
      { status: 500 },
    )
  }

  return NextResponse.json({
    ok: true,
    service: 'whatsapp-crm-api',
    runtime: 'nextjs',
    supabase_url: url,
    time: new Date().toISOString(),
  })
}
