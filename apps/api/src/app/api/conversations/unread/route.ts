import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/auth'
import { hasUnreadConversations } from '@/services/conversations'

export async function GET(request: Request) {
  const auth = await requirePermission(['conversation.read'], request)
  if ('error' in auth) return auth.error

  try {
    return NextResponse.json(
      { data: { has_unread: await hasUnreadConversations(auth.user) } },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch {
    return NextResponse.json({ code: 'db_error', message: 'No se pudo consultar los mensajes sin leer' }, { status: 500 })
  }
}
