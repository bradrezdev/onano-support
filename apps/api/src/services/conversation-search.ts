import { z } from 'zod'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { ConversationError, isPrivileged, type MessageRow } from '@/services/conversations'

const PAGE_SIZE = 25
const Cursor = z.tuple([z.string().datetime({ offset: true }), z.string().uuid()])

type SearchViewer = { id: string; role?: string | null; role_key?: string | null }

export interface ConversationMessageSearchItem {
  id: string
  conversation_id: string
  direction: MessageRow['direction']
  created_at: string
  snippet: string
  contact_name: string | null
  whatsapp_number: string
}

function decodeCursor(value: string | undefined) {
  if (value === undefined) return [null, null] as const
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid Base64url')
    return Cursor.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
  } catch {
    throw new ConversationError('validation_failed', 'El cursor de búsqueda no es válido')
  }
}

export async function searchConversationMessages(viewer: SearchViewer, query: string, cursor?: string) {
  const [createdAt, id] = decodeCursor(cursor)
  const { data, error } = await createSupabaseAdminClient().rpc('search_conversation_messages', {
    p_actor: viewer.id,
    p_privileged: isPrivileged(viewer),
    p_query: query,
    p_before_at: createdAt,
    p_before_id: id,
    p_limit: PAGE_SIZE + 1,
  })
  if (error) throw error
  const rows = (data ?? []) as ConversationMessageSearchItem[]
  const items = rows.slice(0, PAGE_SIZE)
  const last = items.at(-1)
  return {
    items,
    next_cursor: rows.length > PAGE_SIZE && last
      // Keep PostgreSQL's string as-is (including microseconds) to avoid
      // skipping rows with timestamps closer than a JavaScript millisecond.
      ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString('base64url')
      : null,
  }
}

export async function getConversationMessagesAround(
  viewer: SearchViewer,
  conversationId: string,
  messageId: string,
): Promise<MessageRow[]> {
  const target = messageId.toLowerCase()
  const { data, error } = await createSupabaseAdminClient().rpc('conversation_messages_around', {
    p_actor: viewer.id,
    p_privileged: isPrivileged(viewer),
    p_conversation: conversationId,
    p_message: target,
  })
  if (error) throw error
  const messages = (data ?? []) as MessageRow[]
  if (!messages.some((message) => message.id === target)) {
    throw new ConversationError('message_not_found', 'El mensaje ya no está disponible en esta conversación', 404)
  }
  return messages
}
