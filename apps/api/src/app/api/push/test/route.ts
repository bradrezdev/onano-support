import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { parseJson } from '@/lib/validate'
import { getPushConfig, pushEndpointSchema, sendPush, testNotification, type PushRecipient } from '@/lib/web-push'

function error(code: string, message: string, status: number) {
  return NextResponse.json({ code, error: code, message }, { status })
}

export async function POST(request: Request) {
  const result = await requirePermission(['conversation.read'], request)
  if ('error' in result) return result.error
  const config = getPushConfig()
  if (!config) return error('push_disabled', 'Las notificaciones push no están configuradas.', 503)
  const parsed = await parseJson(request, pushEndpointSchema)
  if ('error' in parsed) return parsed.error
  const db = createSupabaseAdminClient()
  const selected = await db.rpc('crm_push_test', { p_profile: result.user.id, p_endpoint: parsed.data.endpoint })
  if (selected.error) return error('push_storage_failed', 'No se pudo consultar la suscripción.', 503)
  const recipient = (selected.data as PushRecipient[] | null)?.[0]
  if (!recipient) return error('push_test_unavailable', 'Activa las notificaciones en este navegador o espera 30 segundos para volver a probar.', 409)
  const outcome = await sendPush(config, recipient, testNotification)
  if (outcome === 'expired') {
    const dropped = await db.rpc('crm_push_drop', { p_id: recipient.id })
    if (dropped.error) console.warn('[web push] no se pudo limpiar una suscripción vencida')
    return error('push_expired', 'La suscripción venció. Desactiva y vuelve a activar las notificaciones.', 410)
  }
  if (outcome !== 'sent') return error('push_delivery_failed', 'El servicio push no aceptó la prueba. Intenta de nuevo en unos segundos.', 502)
  return NextResponse.json({ data: { ok: true } })
}
