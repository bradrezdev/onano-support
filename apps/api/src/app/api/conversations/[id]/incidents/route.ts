import { canReadConversationHistory } from '@/services/conversation-history'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAllPermissions } from '@/lib/auth'
import { parseJson } from '@/lib/validate'
import {
  canAccessConversation,
  findConversationOrThrow,
} from '@/services/conversations'
import { listLinkedTickets } from '@/services/conversation-links'
import {
  IncidentError,
  openConversationIncident,
} from '@/services/conversation-incidents'

type Params = { params: Promise<{ id: string }> }

const IncidentBody = z.object({
  /**
   * The id of the ticket, chosen by the client and kept across retries: it
   * is what makes a retry return the SAME incident instead of opening a
   * second one for the same problem.
   */
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  category_id: z.string().uuid(),
  description: z.string().trim().min(1).max(4000),
  theme_id: z.string().uuid().nullable().optional(),
  flow_id: z.string().uuid().nullable().optional(),
})

/**
 * GET /api/conversations/:id/incidents — the tickets linked to the chat.
 *
 * Reading the incidents needs BOTH keys: `conversation.read` to open the chat
 * and `ticket.read` to see the tickets. An account with sight over the
 * conversations but not over the tickets sees the chat without the incidents
 * — the permission of the section, not of the screen.
 */
export async function GET(request: Request, ctx: Params) {
  const auth = await requireAllPermissions(['conversation.read', 'ticket.read'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  try {
    const conversation = await findConversationOrThrow(id)
    if (!(await canReadConversationHistory(auth.user, conversation))) {
      return NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: 'No tienes acceso a esta conversación',
        },
        { status: 403 },
      )
    }

    const data = await listLinkedTickets(id)
    return NextResponse.json({ data })
  } catch (err) {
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

/**
 * POST /api/conversations/:id/incidents — open an incident FROM the chat and
 * link it to it.
 *
 * The route validates, checks the permissions and translates the error. The
 * write (ticket + history + link) is one transaction inside the database.
 */
export async function POST(request: Request, ctx: Params) {
  const auth = await requireAllPermissions(['conversation.read', 'ticket.create'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  const parsed = await parseJson(request, IncidentBody)
  if ('error' in parsed) return parsed.error

  try {
    const conversation = await findConversationOrThrow(id)
    if (!canAccessConversation(auth.user, conversation)) {
      return NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: 'No tienes acceso a esta conversación',
        },
        { status: 403 },
      )
    }

    if (conversation.status === 'closed') {
      return NextResponse.json({ code: 'conversation_finalized', message: 'Esta atención ya finalizó' }, { status: 409 })
    }
    const incident = await openConversationIncident({
      conversation_id: id,
      actor_id: auth.user.id,
      ticket_id: parsed.data.id,
      category_id: parsed.data.category_id,
      name: parsed.data.name,
      description: parsed.data.description,
      theme_id: parsed.data.theme_id ?? null,
      flow_id: parsed.data.flow_id ?? null,
    })

    return NextResponse.json({ data: incident }, { status: 201 })
  } catch (err) {
    if (err instanceof IncidentError) {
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
