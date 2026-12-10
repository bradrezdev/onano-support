import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission } from '@/lib/auth'
import { getQuery } from '@/lib/validate'
import { ConversationError } from '@/services/conversations'
import { searchConversationMessages } from '@/services/conversation-search'

const SearchQuery = z.object({
  q: z.string().trim().min(2).max(120).refine((q) => !q.includes('\0')),
  cursor: z.string().min(1).max(160).optional(),
})

export async function GET(request: Request) {
  const auth = await requirePermission(['conversation.read'], request)
  if ('error' in auth) return auth.error

  const parsed = SearchQuery.safeParse(getQuery(request))
  if (!parsed.success) {
    return NextResponse.json({
      code: 'validation_failed', error: 'validation_failed', message: 'Escribe entre 2 y 120 caracteres para buscar',
    }, { status: 400 })
  }

  try {
    return NextResponse.json({
      data: await searchConversationMessages(auth.user, parsed.data.q, parsed.data.cursor),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    if (err instanceof ConversationError) {
      return NextResponse.json(
        { code: err.code, error: err.code, message: err.message },
        { status: err.status },
      )
    }
    return NextResponse.json(
      { code: 'db_error', error: 'db_error', message: 'No se pudo buscar en las conversaciones' },
      { status: 500 },
    )
  }
}
