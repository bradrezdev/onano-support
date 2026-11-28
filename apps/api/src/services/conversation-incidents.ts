/**
 * Opening an incident FROM a conversation.
 *
 * The business rule lives here, not in the route: a ticket for the client of
 * the chat, its audit entry and the link to the conversation are ONE write.
 * The route validates the body, checks the permissions and translates the
 * error into a status code.
 *
 * The write itself is a SQL function (`create_conversation_incident`): the
 * ticket, its history row and the link have to land together or not at all.
 * A failure in the middle must not leave a ticket without a link — and a
 * retry must not open a second incident for the same problem, which is what
 * the caller-provided `ticket_id` guarantees.
 */

import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { sanitizeTipTap, extractPlainText } from '@/lib/sanitize'

export interface ConversationIncident {
  id: string
  name: string
  status: 'open' | 'in_progress' | 'closed'
  assigned_to: string | null
  description_plain: string
  updated_at: string
}

export class IncidentError extends Error {
  status: number
  code: string
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

/**
 * The errors the SQL function raises.
 *
 * The SQLSTATE is the contract and the raised text equals the code, so the
 * mapping survives even if the SQLSTATE does not reach the client.
 */
const RPC_ERRORS: Record<string, { code: string; message: string; status: number }> = {
  C0003: {
    code: 'conversation_not_found',
    message: 'Conversación no encontrada',
    status: 404,
  },
  C0007: { code: 'forbidden', message: 'El actor no es válido', status: 403 },
  C0011: {
    code: 'ticket_id_required',
    message: 'Falta el identificador de la incidencia',
    status: 400,
  },
  C0012: {
    code: 'empty_name',
    message: 'La incidencia necesita un nombre',
    status: 400,
  },
  C0013: {
    code: 'empty_description',
    message: 'La incidencia necesita una descripción',
    status: 400,
  },
  C0014: {
    code: 'ticket_id_conflict',
    message: 'Ese identificador ya pertenece a otra incidencia',
    status: 409,
  },
}

function mapRpcError(error: { code?: string; message?: string }): IncidentError {
  const byState = error.code ? RPC_ERRORS[error.code] : undefined
  if (byState) return new IncidentError(byState.code, byState.message, byState.status)

  const text = (error.message ?? '').trim()
  const byText = Object.values(RPC_ERRORS).find((e) => e.code === text)
  if (byText) return new IncidentError(byText.code, byText.message, byText.status)

  // A category (or a project) that does not exist: the client's fault.
  if (error.code === '23503') {
    return new IncidentError('invalid_fk', 'La categoría no existe', 400)
  }
  return new IncidentError('db_error', text || 'Error de base de datos', 500)
}

/**
 * The TipTap document of the description.
 *
 * The panel collects plain text; the server owns the shape of the document so
 * the client can not smuggle nodes the editor would not render.
 */
function descriptionDocument(text: string) {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: text.trim() }] }],
  }
}

export interface OpenIncidentInput {
  conversation_id: string
  actor_id: string
  /** Chosen by the caller and kept across retries: the idempotency key. */
  ticket_id: string
  category_id: string
  name: string
  description: string
  theme_id?: string | null
  flow_id?: string | null
}

export async function openConversationIncident(
  input: OpenIncidentInput,
): Promise<ConversationIncident> {
  const doc = sanitizeTipTap(descriptionDocument(input.description))
  if (!doc) {
    throw new IncidentError('invalid_description', 'La descripción no es válida', 400)
  }
  const plain = extractPlainText(doc)
  if (!plain) {
    throw new IncidentError('empty_description', 'La incidencia necesita una descripción', 400)
  }

  const admin = createSupabaseAdminClient()
  const { data, error } = await admin.rpc('create_conversation_incident', {
    p_conversation_id: input.conversation_id,
    p_actor_id: input.actor_id,
    p_ticket_id: input.ticket_id,
    p_category_id: input.category_id,
    p_name: input.name.trim(),
    p_description: doc,
    p_description_plain: plain,
    p_theme_id: input.theme_id ?? null,
    p_flow_id: input.flow_id ?? null,
  })
  if (error) throw mapRpcError(error)

  const row = (Array.isArray(data) ? data[0] : data) as ConversationIncident | null
  if (!row) {
    throw new IncidentError('db_error', 'No se pudo abrir la incidencia', 500)
  }
  return row
}
