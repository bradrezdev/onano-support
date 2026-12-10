import { canReadConversationHistory } from '@/services/conversation-history'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission } from '@/lib/auth'
import { getQuery, parseJson } from '@/lib/validate'
import { getConversationMessagesAround } from '@/services/conversation-search'
import {
  getConversationDetail,
  findConversationOrThrow,
  reassignConversation,
  ConversationError,
} from '@/services/conversations'

type Params = { params: Promise<{ id: string }> }

/**
 * El cursor del refresco en vivo.
 *
 * Acepta los dos formatos de ISO 8601 que aparecen aquí: con `Z` (el que
 * arma el navegador) y con `+00:00` (el que devuelve la base). Un cursor
 * que no se puede leer es un `400`: una fecha reinterpretada traería el
 * historial equivocado y el agente leería mensajes que no son del chat.
 */
const DetailQuery = z.object({
  since: z.string().datetime({ offset: true }).optional(),
  message: z.string().uuid().optional(),
}).refine(({ since, message }) => !since || !message)

/**
 * GET /api/conversations/:id — thread detail.
 *
 * The live thread follows W2. A holder may also consult the closed history
 * of a client they are currently attending; this does not grant note access.
 */
export async function GET(request: Request, ctx: Params) {
  const auth = await requirePermission(['conversation.read'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  const parsed = DetailQuery.safeParse(getQuery(request))
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: 'validation_failed',
        error: 'validation_failed',
        message: 'Invalid query params',
        details: parsed.error.issues,
      },
      { status: 400 },
    )
  }

  try {
    const existing = await findConversationOrThrow(id)
    if (!(await canReadConversationHistory(auth.user, existing))) {
      return NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: 'No tienes acceso a esta conversación',
        },
        { status: 403 },
      )
    }

    const data = parsed.data.message
      ? await getConversationDetail(id, null, await getConversationMessagesAround(auth.user, id, parsed.data.message))
      : await getConversationDetail(id, parsed.data.since ?? null)
    if (!data) {
      return NextResponse.json(
        { code: 'not_found', error: 'not_found', message: 'Conversación no encontrada' },
        { status: 404 },
      )
    }
    return NextResponse.json({ data }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    if (err instanceof ConversationError) {
      return NextResponse.json(
        { code: err.code, error: err.code, message: err.message },
        { status: err.status },
      )
    }
    return NextResponse.json(
      {
        code: 'db_error',
        error: 'db_error',
        message: (err as Error).message,
      },
      { status: 500 },
    )
  }
}

const ConversationPatchBody = z.object({
  assigned_agent_id: z.string().uuid().nullable(),
  /**
   * Mandatory: a handover without a reason is not auditable. The reason
   * lands in `conversation_audit_log` next to the actor and the holders.
   */
  reason: z.string().trim().min(1).max(500),
  /**
   * The version the client saw. If the chat changed meanwhile the transfer
   * is rejected with 409 instead of overwriting the other change.
   */
  expected_version: z.number().int().positive(),
})

/**
 * PATCH /api/conversations/:id — W4, Admin/Supervisor reassign.
 * Setting `assigned_agent_id` to null returns the conversation to the queue.
 */
export async function PATCH(request: Request, ctx: Params) {
  const auth = await requirePermission(['conversation.reassign'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  const parsed = await parseJson(request, ConversationPatchBody)
  if ('error' in parsed) return parsed.error

  try {
    const conversation = await reassignConversation(
      id,
      parsed.data.assigned_agent_id,
      auth.user.id,
      parsed.data.reason,
      parsed.data.expected_version,
    )
    return NextResponse.json({ data: conversation })
  } catch (err) {
    if (err instanceof ConversationError) {
      return NextResponse.json(
        { code: err.code, error: err.code, message: err.message },
        { status: err.status },
      )
    }
    return NextResponse.json(
      { code: 'db_error', error: 'db_error', message: (err as Error).message },
      { status: 500 },
    )
  }
}