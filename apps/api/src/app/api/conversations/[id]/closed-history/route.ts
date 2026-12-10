import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/auth'
import { ConversationError, findConversationOrThrow } from '@/services/conversations'
import { canReadConversationHistory, listClosedHistory } from '@/services/conversation-history'

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(['conversation.read'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params
  try {
    const thread = await findConversationOrThrow(id)
    if (!(await canReadConversationHistory(auth.user, thread))) {
      return NextResponse.json({ code: 'forbidden', message: 'No tienes acceso a esta atención' }, { status: 403 })
    }
    const data = await listClosedHistory(auth.user, thread.contact_id,
      thread.channel === 'whatsapp' && thread.status !== 'closed' && thread.assigned_agent_id === auth.user.id)
    return NextResponse.json({ data }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    if (err instanceof ConversationError) return NextResponse.json({ code: err.code, message: err.message }, { status: err.status })
    return NextResponse.json({ code: 'db_error', message: 'No se pudo consultar el historial cerrado' }, { status: 500 })
  }
}
