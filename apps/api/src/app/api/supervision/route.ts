import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission } from '@/lib/auth'
import { parseJson } from '@/lib/validate'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

const Action = z.object({
  conversation_id: z.string().uuid(),
  action: z.literal('resolve_escalation'),
})

export async function GET(request: Request) {
  const auth = await requirePermission(['conversation.reassign'], request)
  if ('error' in auth) return auth.error
  const db = createSupabaseAdminClient()
  const [queue, escalations, assigned, active] = await Promise.all([
    db.from('conversations').select('id, contact_id, status, unread_count, last_message_at, contact:contacts(id, name, whatsapp_number)').is('assigned_agent_id', null).neq('status', 'closed').order('last_message_at', { ascending: false }).limit(100),
    db.from('conversations').select('id, contact_id, assigned_agent_id, escalated_by_id, escalated_to_id, escalated_at, status, unread_count, last_message_at, contact:contacts(id, name, whatsapp_number)').not('escalated_to_id', 'is', null).neq('status', 'closed').order('escalated_at', { ascending: true }).limit(100),
    db.from('conversations').select('assigned_agent_id').not('assigned_agent_id', 'is', null).neq('status', 'closed').limit(1000),
    db.from('conversations').select('id, contact_id, assigned_agent_id, status, last_message_at, contact:contacts(id, name, whatsapp_number)').not('assigned_agent_id', 'is', null).neq('status', 'closed').order('last_message_at', { ascending: false, nullsFirst: false }).limit(12),
  ])
  const failed = [queue, escalations, assigned, active].find((result) => result.error)
  if (failed?.error) return NextResponse.json({ code: 'db_error', message: failed.error.message }, { status: 500 })
  const ids = [...new Set([...(escalations.data ?? []).flatMap((item) => [item.assigned_agent_id, item.escalated_by_id, item.escalated_to_id]), ...(assigned.data ?? []).map((item) => item.assigned_agent_id), ...(active.data ?? []).map((item) => item.assigned_agent_id)].filter((id): id is string => Boolean(id)))]
  const people = ids.length ? await db.from('profiles').select('id, display_name, role_key').in('id', ids) : { data: [], error: null }
  if (people.error) return NextResponse.json({ code: 'db_error', message: people.error.message }, { status: 500 })
  const byId = new Map((people.data ?? []).map((person) => [person.id, person]))
  const workload = new Map<string, number>()
  for (const row of assigned.data ?? []) {
    const agentId = row.assigned_agent_id as string | null
    if (agentId) workload.set(agentId, (workload.get(agentId) ?? 0) + 1)
  }
  return NextResponse.json({ data: {
    queue: queue.data ?? [],
    active: (active.data ?? []).map((item) => ({ ...item, assignee: byId.get(item.assigned_agent_id) ?? null })),
    escalations: (escalations.data ?? []).map((item) => ({ ...item, assignee: item.assigned_agent_id ? byId.get(item.assigned_agent_id) ?? null : null, requested_by: item.escalated_by_id ? byId.get(item.escalated_by_id) ?? null : null, requested_to: item.escalated_to_id ? byId.get(item.escalated_to_id) ?? null : null })),
    workload: [...workload].map(([id, open_count]) => ({ agent: byId.get(id) ?? { id, display_name: 'Agente', role_key: null }, open_count })).sort((a, b) => b.open_count - a.open_count),
  } })
}

export async function PATCH(request: Request) {
  const auth = await requirePermission(['conversation.reassign'], request)
  if ('error' in auth) return auth.error
  const parsed = await parseJson(request, Action)
  if ('error' in parsed) return parsed.error
  const db = createSupabaseAdminClient()
  const { data, error } = await db.from('conversations').update({ escalated_to_id: null, escalated_by_id: null, escalated_at: null }).eq('id', parsed.data.conversation_id).not('escalated_to_id', 'is', null).select('id').maybeSingle()
  if (error) return NextResponse.json({ code: 'db_error', message: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ code: 'escalation_resolved', message: 'La solicitud ya fue atendida.' }, { status: 409 })
  return NextResponse.json({ data: { conversation_id: data.id, resolved_by: auth.user.id } })
}
