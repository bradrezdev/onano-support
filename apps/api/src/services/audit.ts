/**
 * Audit trail (A1 + recommendation 4).
 *
 * Reads the append-only ticket and conversation logs.
 *
 * This module is READ-ONLY by construction: there is no write function here.
 * The black box works only if nobody can alter it, so writes go straight to
 * ticket_history from the services that own the mutation, and there is no
 * exported path to edit or delete an entry.
 */

import { createSupabaseAdminClient } from '@/lib/supabase/admin'

export type AuditAction =
  | 'created'
  | 'updated'
  | 'assigned'
  | 'reassigned'
  | 'category_changed'
  | 'theme_changed'
  | 'flow_changed'
  | 'status_changed'
  | 'closed'
  | 'reopened'
  | 'trashed'
  | 'restored'

export type AuditScope = 'ticket' | 'conversation'

export interface AuditEntry {
  id: string
  scope: AuditScope
  action: string
  actor_id: string
  actor_name: string | null
  actor_role: string
  target_id: string
  target_label: string | null
  from_value: unknown
  to_value: unknown
  created_at: string
}

/**
 * A1 only cares about what Supervisores and Soporte did. Admin moves are
 * excluded: the page exists to watch the team, not to watch yourself.
 */
const WATCHED_ROLES = ['supervisor', 'soporte']

export async function listAuditEntries(filter: {
  action?: AuditAction
  actor_id?: string
  scope?: AuditScope
  page?: number
  limit?: number
}): Promise<AuditEntry[]> {
  const admin = createSupabaseAdminClient()
  const page = filter.page ?? 1
  const limit = filter.limit ?? 50
  const scope = filter.scope ?? 'ticket'

  if (scope === 'conversation') {
    return listConversationAudit(filter, page, limit)
  }

  let q = admin
    .from('ticket_history')
    .select(
      'id, ticket_id, action, actor_id, from_value, to_value, created_at, ' +
        'profiles!ticket_history_actor_id_fkey(id, display_name, role), ' +
        'tickets!ticket_history_ticket_id_fkey(id, name)',
    )
    .in('profiles.role', WATCHED_ROLES)
    .order('created_at', { ascending: false })
    .range((page - 1) * limit, page * limit - 1)

  if (filter.action) q = q.eq('action', filter.action)
  if (filter.actor_id) q = q.eq('actor_id', filter.actor_id)

  const { data, error } = await q
  if (error) throw error

  return ((data ?? []) as unknown as TicketHistoryJoined[]).map(toAuditEntry)
}

interface TicketHistoryJoined {
  id: string
  ticket_id: string
  action: string
  actor_id: string
  from_value: unknown
  to_value: unknown
  created_at: string
  profiles: { id: string; display_name: string | null; role: string } | null
  tickets: { id: string; name: string } | null
}

type AttentionAuditRow = {
  id: string
  conversation_id: string
  actor_id: string
  reason: string
  action: 'assigned' | 'reassigned' | 'closed' | null
  previous_assignee_id: string | null
  new_assignee_id: string | null
  created_at: string
  conversation: { contact: { name: string | null; whatsapp_number: string } | null } | null
}

async function listConversationAudit(
  filter: { action?: AuditAction; actor_id?: string },
  page: number,
  limit: number,
): Promise<AuditEntry[]> {
  const admin = createSupabaseAdminClient()
  let q = admin.from('conversation_audit_log')
    .select('id, conversation_id, actor_id, reason, action, previous_assignee_id, new_assignee_id, created_at, conversation:conversations(contact:contacts(name, whatsapp_number))')
    .order('created_at', { ascending: false }).order('id', { ascending: false })
    .range((page - 1) * limit, page * limit - 1)
  if (filter.actor_id) q = q.eq('actor_id', filter.actor_id)
  if (filter.action === 'assigned') q = q.or('action.eq.assigned,and(action.is.null,reason.eq.take)')
  else if (filter.action === 'closed') q = q.eq('action', 'closed')
  else if (filter.action === 'reassigned') q = q.or('action.eq.reassigned,and(action.is.null,reason.neq.take)')
  else if (filter.action) return []

  const { data, error } = await q
  if (error) throw error
  const rows = (data ?? []) as unknown as AttentionAuditRow[]
  if (!rows.length) return []
  const ids = [...new Set(rows.flatMap(row => [row.actor_id, row.previous_assignee_id, row.new_assignee_id])
    .filter((id): id is string => Boolean(id)))]
  const { data: profiles, error: profilesError } = await admin.from('profiles')
    .select('id, display_name, role_key').in('id', ids)
  if (profilesError) throw profilesError
  const typedProfiles = (profiles ?? []) as Array<{ id: string; display_name: string | null; role_key: string }>
  const people = new Map(typedProfiles.map(p => [p.id, p]))
  const owner = (id: string | null) => id ? people.get(id)?.display_name ?? null : null
  return rows.map(row => {
    const action = row.action ?? (row.reason === 'take' ? 'assigned' : 'reassigned')
    const person = people.get(row.actor_id)
    const contact = row.conversation?.contact
    return {
      id: row.id, scope: 'conversation', action,
      actor_id: row.actor_id, actor_name: person?.display_name ?? null, actor_role: person?.role_key ?? 'unknown',
      target_id: row.conversation_id, target_label: contact?.name ?? contact?.whatsapp_number ?? null,
      from_value: { responsable: owner(row.previous_assignee_id) },
      to_value: { responsable: owner(row.new_assignee_id), ...(action === 'reassigned' ? { motivo: row.reason } : {}) },
      created_at: row.created_at,
    }
  })
}

function toAuditEntry(row: TicketHistoryJoined): AuditEntry {
  return {
    id: row.id,
    scope: 'ticket',
    action: row.action,
    actor_id: row.actor_id,
    actor_name: row.profiles?.display_name ?? null,
    actor_role: row.profiles?.role ?? 'unknown',
    target_id: row.ticket_id,
    target_label: row.tickets?.name ?? null,
    from_value: row.from_value,
    to_value: row.to_value,
    created_at: row.created_at,
  }
}