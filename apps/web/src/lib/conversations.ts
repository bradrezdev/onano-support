/**
 * Conversation types and API client helpers (browser side).
 */

export type Role = 'admin' | 'supervisor' | 'soporte'

export interface ConversationContact {
  id: string
  whatsapp_number: string
  name: string | null
  /** Present in the detail endpoint; absent in the list. */
  country?: string | null
}

export interface Conversation {
  id: string
  contact_id: string
  assigned_agent_id: string | null
  status: 'open' | 'pending' | 'closed'
  finalized_at?: string | null
  escalated_to_id?: string | null
  last_message_at: string | null
  last_message_preview: string | null
  unread_count: number
  created_at: string
  contact: ConversationContact | null
  assignment_version: number
  /** The person in charge, by name. Present in the detail endpoint. */
  assigned_agent?: { id: string; display_name: string | null } | null
}

export interface ConversationMessage {
  media_urls?: string[]
  id: string
  conversation_id: string
  direction: 'in' | 'out'
  body: string | null
  twilio_sid: string | null
  twilio_status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | null
  sent_by_id: string | null
  created_at: string
}

export interface ConversationDetail {
  conversation: Conversation
  messages: ConversationMessage[]
}

/**
 * An incident of the chat: a ticket linked to the conversation.
 *
 * The panel calls them "incidencias"; the product calls the records
 * "tickets". Same thing, different word.
 */
export interface ConversationIncident {
  id: string
  name: string
  status: 'open' | 'in_progress' | 'closed'
  assigned_to: string | null
  description_plain: string
  updated_at: string
}

/**
 * An internal note of the chat.
 *
 * A note lives in `notes`, never in `messages`: it is for the team and it
 * does not reach the customer.
 */
export interface ConversationNote {
  id: string
  conversation_id: string
  body: string
  created_at: string
  author: { id: string; display_name: string | null } | null
}

/** Lightweight summary used by ticket↔conversation cross-links. */
export interface LinkedConversationSummary {
  id: string
  contact_id: string
  status: 'open' | 'pending' | 'closed'
  last_message_at: string | null
  last_message_preview: string | null
}

export function previewSnippet(text: string | null, max = 80): string {
  if (!text) return '(sin contenido)'
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine
}

/**
 * La ventana de solape del cursor del refresco en vivo.
 *
 * `public.messages` no tiene `updated_at`: el estado de entrega de un mensaje
 * lo cambia el status callback de Twilio SIN mover `created_at`. Un cursor
 * exacto se tragaría ese cambio, así que el cursor se adelanta un minuto y el
 * último mensaje se vuelve a traer. Es lo que está cambiando; lo más viejo ya
 * está settled.
 */
export const LIVE_CURSOR_OVERLAP_MS = 60_000

/**
 * El cursor del refresco: la marca del último mensaje que el navegador tiene.
 *
 * Se usa el último mensaje QUE SE TIENE, no el `last_message_at` de la
 * conversación: si el navegador se quedó atrás, el cursor tiene que ir
 * atrás también, o los mensajes perdidos no volverían nunca.
 */
export function liveCursor(messages: ConversationMessage[]): string | null {
  const last = messages[messages.length - 1]
  if (!last) return null
  const at = new Date(last.created_at).getTime()
  if (!Number.isFinite(at)) return null
  return new Date(at - LIVE_CURSOR_OVERLAP_MS).toISOString()
}

/**
 * Une el hilo que llega con el que ya está en pantalla.
 *
 * Por id, no por posición: el refresco puede traer un mensaje que ya se ve
 * (el solape del cursor) y uno nuevo, y el que ya se ve llega con su estado
 * de entrega actualizado.
 */
export function mergeConversationMessages(
  prev: ConversationMessage[],
  incoming: ConversationMessage[],
): ConversationMessage[] {
  if (incoming.length === 0) return prev
  const byId = new Map(prev.map((m) => [m.id, m]))
  let changed = false
  for (const m of incoming) {
    const previous = byId.get(m.id)
    if (previous && JSON.stringify(previous) === JSON.stringify(m)) continue
    byId.set(m.id, m)
    changed = true
  }
  if (!changed) return prev
  return [...byId.values()].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  )
}

export const CONVERSATION_READ_EVENT = 'crm:conversation-read'
