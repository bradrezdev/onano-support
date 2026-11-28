/**
 * Internal notes attached to a conversation.
 *
 * A NOTE IS NOT A MESSAGE. The team annotates a chat for itself; the customer
 * never reads it. That separation is structural, not a flag: the note lives in
 * `notes`, and nothing in this module writes to `messages`. The outbound
 * WhatsApp path reads `messages` and only `messages`, so an annotation can not
 * reach the customer by accident (PRODUCT_SPEC: "Notas internas separadas de
 * los chats").
 *
 * The table already exists in the schema (`notes`, with `contact_id` OR
 * `conversation_id`); this service binds it to the conversation.
 */

import { createSupabaseAdminClient } from '@/lib/supabase/admin'

export interface NoteAuthor {
  id: string
  display_name: string | null
}

export interface ConversationNote {
  id: string
  conversation_id: string
  body: string
  created_at: string
  author: NoteAuthor | null
}

export class NoteError extends Error {
  status: number
  code: string
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

interface NoteRow {
  id: string
  conversation_id: string
  body: string
  created_at: string
  author_id: string | null
}

/**
 * The names of the authors, in ONE extra round trip.
 *
 * The note rows carry `author_id`; the panel shows a name next to the date, so
 * the names are resolved here instead of one query per note.
 */
async function loadAuthors(ids: string[]): Promise<Map<string, NoteAuthor>> {
  const unique = [...new Set(ids.filter((id) => id.length > 0))]
  if (unique.length === 0) return new Map()

  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('profiles')
    .select('id, display_name')
    .in('id', unique)
  if (error) throw error

  const map = new Map<string, NoteAuthor>()
  for (const row of (data ?? []) as NoteAuthor[]) map.set(row.id, row)
  return map
}

/**
 * The notes of one conversation, newest first.
 *
 * The order is the one the panel reads: the latest annotation is the one the
 * operator needs to see without scrolling.
 */
export async function listConversationNotes(
  conversationId: string,
): Promise<ConversationNote[]> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('notes')
    .select('id, conversation_id, body, created_at, author_id')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
  if (error) throw error

  const rows = (data ?? []) as NoteRow[]
  const authors = await loadAuthors(rows.map((r) => r.author_id ?? ''))

  return rows.map((row) => ({
    id: row.id,
    conversation_id: row.conversation_id,
    body: row.body,
    created_at: row.created_at,
    author: row.author_id ? (authors.get(row.author_id) ?? null) : null,
  }))
}

/**
 * Writes ONE internal note for the conversation.
 *
 * It never touches `messages`: the customer does not read this.
 */
export async function createConversationNote(
  conversationId: string,
  body: string,
  authorId: string,
): Promise<ConversationNote> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('notes')
    .insert({
      conversation_id: conversationId,
      author_id: authorId,
      // The route already trimmed the body (the schema validates it); the
      // service normalizes again so a direct caller cannot store a note with
      // nothing but spaces.
      body: body.trim(),
    })
    .select('id, conversation_id, body, created_at, author_id')
    .single<NoteRow>()

  if (error) throw error
  if (!data) throw new NoteError('db_error', 'No se pudo guardar la nota', 500)

  const authors = await loadAuthors([authorId])
  return {
    id: data.id,
    conversation_id: data.conversation_id,
    body: data.body,
    created_at: data.created_at,
    author: authors.get(authorId) ?? null,
  }
}
