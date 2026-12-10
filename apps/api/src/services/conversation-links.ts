/**
 * Conversation ↔ Ticket link service.
 * Schema: `conversation_tickets(conversation_id, ticket_id, linked_by, linked_at)`
 * with composite PK and cascade delete on either side.
 */

import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { canWriteConversation } from '@/services/conversations'

export interface LinkedTicketSummary {
  id: string
  name: string
  status: 'open' | 'in_progress' | 'closed'
  assigned_to: string | null
  updated_at: string
  /** The plain text of the ticket: the panel shows it under the title. */
  description_plain: string
}

export interface LinkedConversationSummary {
  id: string
  contact_id: string
  status: 'open' | 'pending' | 'closed'
  last_message_at: string | null
  last_message_preview: string | null
}

export class LinkError extends Error {
  status: number
  code: string
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

/**
 * An embedded resource: PostgREST returns it as an object when the relation
 * is many to one, and as an array when it is one to many. Both are read the
 * same way.
 */
type Embedded<T> = T | T[] | null | undefined

function firstEmbedded<T>(value: Embedded<T>): T | null {
  if (!value) return null
  if (Array.isArray(value)) return value.length > 0 ? value[0]! : null
  return value
}

export async function listLinkedTickets(
  conversationId: string,
): Promise<LinkedTicketSummary[]> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('conversation_tickets')
    .select('ticket_id, tickets(id, name, status, assigned_to, updated_at, description_plain)')
    .eq('conversation_id', conversationId)
  if (error) throw error
  // The embedded resource comes back as an OBJECT (the relation is many to
  // one) and as an ARRAY in other shapes of the same embed. Both are read
  // here: the flattening that assumed "always an array" made the list come
  // back EMPTY against the real database.
  const rows = (data ?? []) as Array<{ tickets: Embedded<LinkedTicketSummary> }>
  const out: LinkedTicketSummary[] = []
  for (const r of rows) {
    const ticket = firstEmbedded(r.tickets)
    if (ticket) out.push(ticket)
  }
  return out
}

export async function listLinkedConversations(
  ticketId: string,
): Promise<LinkedConversationSummary[]> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('conversation_tickets')
    .select('conversation_id, conversations(id, contact_id, status, last_message_at, last_message_preview)')
    .eq('ticket_id', ticketId)
  if (error) throw error
  const rows = (data ?? []) as Array<{ conversations: Embedded<LinkedConversationSummary> }>
  const out: LinkedConversationSummary[] = []
  for (const r of rows) {
    const conversation = firstEmbedded(r.conversations)
    if (conversation) out.push(conversation)
  }
  return out
}

export async function linkTicketToConversation(
  conversationId: string,
  ticketId: string,
  actor: { id: string; role_key?: string | null; role?: string | null },
): Promise<{ conversation_id: string; ticket_id: string; linked_by: string; linked_at: string }> {
  const admin = createSupabaseAdminClient()
  const [{ data: ticket, error: tErr }, { data: conv, error: cErr }] = await Promise.all([
    admin.from('tickets').select('id, contact_id').eq('id', ticketId).is('deleted_at', null).maybeSingle<{ id: string; contact_id: string | null }>(),
    admin.from('conversations').select('id, contact_id, assigned_agent_id, status').eq('id', conversationId).maybeSingle<{ id: string; contact_id: string; assigned_agent_id: string | null; status: string }>(),
  ])
  if (tErr) throw tErr
  if (cErr) throw cErr
  if (!conv) throw new LinkError('conversation_not_found', 'Conversación no encontrada', 404)
  if (!canWriteConversation(actor, conv)) throw new LinkError('forbidden', 'No puedes vincular incidencias a esta atención', 403)
  if (conv.status === 'closed') throw new LinkError('conversation_finalized', 'Esta atención ya finalizó', 409)
  if (!ticket || ticket.contact_id !== conv.contact_id) throw new LinkError('ticket_not_found', 'No se encontró una incidencia de este cliente', 404)

  const { data, error } = await admin
    .from('conversation_tickets')
    .upsert(
      { conversation_id: conversationId, ticket_id: ticketId, linked_by: actor.id },
      { onConflict: 'conversation_id,ticket_id' },
    )
    .select('conversation_id, ticket_id, linked_by, linked_at')
    .single<{ conversation_id: string; ticket_id: string; linked_by: string; linked_at: string }>()
  if (error) throw error
  return data
}

export async function linkArchivedAttentionIncident(conversationId: string, ticketId: string, actorId: string) {
  const { error, data } = await createSupabaseAdminClient().rpc('link_archived_attention_incident', {
    p_conversation_id: conversationId, p_ticket_id: ticketId, p_actor_id: actorId,
  })
  if (error) {
    switch (error.code) {
      case 'C0003': throw new LinkError('conversation_not_found', 'Conversación no encontrada', 404)
      case '42501': throw new LinkError('forbidden', 'No puedes vincular incidencias a esta atención', 403)
      case 'C0040': throw new LinkError('conversation_not_archived', 'Esta atención no está cerrada', 409)
      case 'C0041': throw new LinkError('ticket_not_found', 'No se encontró una incidencia de este cliente', 404)
      default: throw error
    }
  }
  const row = Array.isArray(data) ? data[0] : data
  if (!row) throw new LinkError('db_error', 'No se pudo vincular la conversación', 500)
  return row
}

export async function unlinkTicketFromConversation(
  conversationId: string,
  ticketId: string,
): Promise<{ removed: boolean }> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('conversation_tickets')
    .delete()
    .eq('conversation_id', conversationId)
    .eq('ticket_id', ticketId)
    .select('conversation_id')
  if (error) throw error
  return { removed: ((data ?? []) as unknown[]).length > 0 }
}
