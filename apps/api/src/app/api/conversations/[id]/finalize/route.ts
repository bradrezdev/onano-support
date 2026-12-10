import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAllPermissions } from '@/lib/auth'
import { parseJson } from '@/lib/validate'
import { ConversationError, finalizeConversation } from '@/services/conversations'

const FinalizeBody = z.strictObject({
  expected_version: z.number().int().nonnegative(),
  last_message_at: z.string().datetime({ offset: true }).nullable(),
})

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAllPermissions(['conversation.read', 'conversation.assign'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ code: 'validation_failed', message: 'La atención no es válida' }, { status: 400 })
  }
  const parsed = await parseJson(request, FinalizeBody)
  if ('error' in parsed) return parsed.error
  try {
    const data = await finalizeConversation(id, auth.user.id, parsed.data.expected_version, parsed.data.last_message_at)
    return NextResponse.json({ data })
  } catch (err) {
    if (err instanceof ConversationError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status })
    }
    return NextResponse.json({ code: 'db_error', message: 'No se pudo finalizar la atención' }, { status: 500 })
  }
}
