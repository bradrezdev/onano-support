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