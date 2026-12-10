import { NextResponse } from 'next/server'
import { requireAllPermissions } from '@/lib/auth'
import { unlinkTicketFromConversation, LinkError } from '@/services/conversation-links'
import { canWriteConversation, ConversationError, findConversationOrThrow } from '@/services/conversations'

type Params = { params: Promise<{ id: string; ticketId: string }> }

export async function DELETE(request: Request, ctx: Params) {
  const auth = await requireAllPermissions(['conversation.read', 'ticket.assign'], request)
  if ('error' in auth) return auth.error
  const { id, ticketId } = await ctx.params

  try {
    const conversation = await findConversationOrThrow(id)
    if (!canWriteConversation(auth.user, conversation)) {
      return NextResponse.json({ code: 'forbidden', message: 'No tienes acceso para modificar esta atención' }, { status: 403 })
    }
    if (conversation.status === 'closed') {
      return NextResponse.json({ code: 'conversation_finalized', message: 'Esta atención ya finalizó' }, { status: 409 })
    }
    const result = await unlinkTicketFromConversation(id, ticketId)
    return NextResponse.json({ data: result })
  } catch (err) {
    if (err instanceof LinkError || err instanceof ConversationError) {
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
