import { canReadConversationHistory } from '@/services/conversation-history'
import { NextResponse } from 'next/server'
import { requireAllPermissions } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { ConversationError, findConversationOrThrow } from '@/services/conversations'

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAllPermissions(['conversation.read', 'ticket.read'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params
  try {
    const conversation = await findConversationOrThrow(id)
    if (!(await canReadConversationHistory(auth.user, conversation))) {
      return NextResponse.json({ code: 'forbidden', message: 'No tienes acceso a esta atención' }, { status: 403 })
    }
    let query = createSupabaseAdminClient().from('tickets')
      .select('id, name').eq('contact_id', conversation.contact_id)
      .is('deleted_at', null)
      .order('updated_at', { ascending: false }).limit(50)
    if (conversation.status !== 'closed') query = query.neq('status', 'closed')
    const { data, error } = await query
    if (error) throw error
    return NextResponse.json({ data: data ?? [] }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    if (err instanceof ConversationError) return NextResponse.json({ code: err.code, message: err.message }, { status: err.status })
    return NextResponse.json({ code: 'db_error', message: 'No se pudieron consultar las incidencias pendientes' }, { status: 500 })
  }
}
