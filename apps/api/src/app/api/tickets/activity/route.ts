import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

const labels: Record<string, string> = {
  created: 'creó la incidencia',
  assigned: 'cambió el responsable',
  reassigned: 'cambió el responsable',
  category_changed: 'cambió la categoría',
  theme_changed: 'cambió el proyecto',
  flow_changed: 'cambió la etapa',
  status_changed: 'cambió el estado',
  closed: 'cerró la incidencia',
  reopened: 'reabrió la incidencia',
  restored: 'restauró la incidencia',
  replied: 'respondió en la incidencia',
  updated: 'actualizó la incidencia',
}

type ActivityRow = {
  id: string
  ticket_id: string
  ticket_name: string
  actor_name: string | null
  action: string
  created_at: string
}

export async function GET(request: Request) {
  const auth = await requirePermission(['ticket.read'], request)
  if ('error' in auth) return auth.error

  try {
    const { data, error } = await createSupabaseAdminClient().rpc('recent_incident_activity', {
      p_actor: auth.user.id,
    })
    if (error) throw error
    const events = (data ?? []) as ActivityRow[]
    return NextResponse.json({ data: events.map((event) => ({
      id: event.id,
      ticket_id: event.ticket_id,
      ticket_name: event.ticket_name,
      actor_name: event.actor_name?.trim() || 'El sistema',
      action: event.action,
      label: Object.hasOwn(labels, event.action) ? labels[event.action] : 'actualizó la incidencia',
      created_at: event.created_at,
    })) }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({
      code: 'db_error', error: 'db_error', message: 'No se pudo cargar la actividad reciente',
    }, { status: 500 })
  }
}
