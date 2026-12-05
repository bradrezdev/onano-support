import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission } from '@/lib/auth'
import { parseJson } from '@/lib/validate'
import { markConversationRead } from '@/services/conversations'

const ReadBody = z.object({
  last_message_at: z.string().datetime({ offset: true }),
  unread_count: z.number().int().positive().max(2147483647),
  assignment_version: z.number().int().nonnegative(),
})

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(['conversation.read'], request)
  if ('error' in auth) return auth.error

  const { id } = await ctx.params
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ code: 'validation_failed', message: 'Conversación no válida' }, { status: 400 })
  }
  const parsed = await parseJson(request, ReadBody)
  if ('error' in parsed) return parsed.error

  try {
    // No row updated also covers a disappearing or inaccessible chat,
    // without exposing its existence or changing another agent's queue.
    const updated = await markConversationRead(id, auth.user, parsed.data)
    return NextResponse.json({ data: { updated } })
  } catch {
    return NextResponse.json({ code: 'db_error', message: 'No se pudo marcar la conversación como leída' }, { status: 500 })
  }
}
