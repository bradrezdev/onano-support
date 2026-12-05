import { NextResponse } from 'next/server'
import { requirePermission, requireUser } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { parseJson } from '@/lib/validate'
import { getPushConfig, pushEndpointSchema, pushSubscriptionSchema } from '@/lib/web-push'

function error(code: string, message: string, status: number) {
  return NextResponse.json({ code, error: code, message }, { status })
}

export async function POST(request: Request) {
  const result = await requirePermission(['conversation.read'], request)
  if ('error' in result) return result.error
  if (!getPushConfig()) return error('push_disabled', 'Las notificaciones push no están configuradas.', 503)
  const parsed = await parseJson(request, pushSubscriptionSchema)
  if ('error' in parsed) return parsed.error
  const { endpoint, keys } = parsed.data
  const registration = await createSupabaseAdminClient().rpc('crm_push_register', {
    p_profile: result.user.id,
    p_endpoint: endpoint,
    p_p256dh: keys.p256dh,
    p_auth: keys.auth,
  })
  if (registration.error) return error('push_storage_failed', 'No se pudo activar la suscripción.', 503)
  if (registration.data !== true) {
    return error('push_unavailable', 'El navegador ya está vinculado a otra cuenta o se alcanzó el límite de 10 dispositivos.', 409)
  }
  return NextResponse.json({ data: { ok: true } })
}

export async function DELETE(request: Request) {
  const result = await requireUser(request)
  if ('error' in result) return result.error
  const parsed = await parseJson(request, pushEndpointSchema)
  if ('error' in parsed) return parsed.error
  const deletion = await createSupabaseAdminClient().rpc('crm_push_unsubscribe', {
    p_profile: result.user.id,
    p_endpoint: parsed.data.endpoint,
  })
  if (deletion.error) return error('push_storage_failed', 'No se pudo desactivar la suscripción.', 503)
  return NextResponse.json({ data: { ok: true } })
}
