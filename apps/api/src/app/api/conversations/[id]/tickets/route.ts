import { canReadConversationHistory } from '@/services/conversation-history'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAllPermissions } from '@/lib/auth'
import { parseJson } from '@/lib/validate'
import { listLinkedTickets, linkTicketToConversation, linkArchivedAttentionIncident, LinkError } from '@/services/conversation-links'
import { ConversationError, findConversationOrThrow } from '@/services/conversations'

type Params = { params: Promise<{ id: string }> }

const LinkBody = z.object({
  ticket_id: z.string().uuid(),
  from_archive: z.literal(true).optional(),
})

export async function GET(request: Request, ctx: Params) {
  const auth = await requireAllPermissions(['conversation.read', 'ticket.read'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  try {
    const conversation = await findConversationOrThrow(id)
    if (!(await canReadConversationHistory(auth.user, conversation))) {
      return NextResponse.json({ code: 'forbidden', message: 'No tienes acceso a esta atención' }, { status: 403 })
    }
    const data = await listLinkedTickets(id)
    return NextResponse.json({ data })
  } catch (err) {
    if (err instanceof ConversationError) return NextResponse.json({ code: err.code, message: err.message }, { status: err.status })
    return NextResponse.json(
      { code: 'db_error', error: 'db_error', message: (err as Error).message },
      { status: 500 },
    )
  }
}

/**
 * Link an existing ticket to this conversation. Idempotent on the composite
 * PK (conversation_id, ticket_id). Multiple tickets per conversation allowed.
 */
export async function POST(request: Request, ctx: Params) {
  const auth = await requireAllPermissions(['conversation.read', 'ticket.read', 'ticket.create'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  const parsed = await parseJson(request, LinkBody)
  if ('error' in parsed) return parsed.error

  try {
    const link = parsed.data.from_archive
      ? await linkArchivedAttentionIncident(id, parsed.data.ticket_id, auth.user.id)
      : await linkTicketToConversation(id, parsed.data.ticket_id, auth.user)
    return NextResponse.json({ data: link }, { status: 201 })
  } catch (err) {
    if (err instanceof LinkError) {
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
