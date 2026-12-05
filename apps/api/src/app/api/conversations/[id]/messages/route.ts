import { NextResponse } from 'next/server'
import { MediaValidationError } from '@/services/chat-media'
import { z } from 'zod'
import { requirePermission } from '@/lib/auth'
import { parseJson } from '@/lib/validate'
import { ConversationError } from '@/services/conversations'
import { sendOutboundReply, WhatsappOutboundError } from '@/services/whatsapp-outbound'

type Params = { params: Promise<{ id: string }> }

const ReplyBody = z.object({
  body: z.string().min(1).max(4096),
})

/**
 * Agent posts an outbound reply.
 *
 * The message is REGISTERED first (which validates the chat assignment in the
 * same transaction) and SENT to WhatsApp right after. The order is not
 * cosmetic: a reply must never reach a customer from an agent who lost the
 * chat. If the send fails, the row stays marked `failed` so the agent sees
 * that it did not go out.
 */
export async function POST(request: Request, ctx: Params) {
  const auth = await requirePermission(['conversation.assign'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  let file: File | undefined
  let body: string
  if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
    const form = await request.formData()
    const attachment = form.get('file')
    const caption = form.get('body') ?? ''
    if (!(attachment instanceof File) || typeof caption !== 'string' || caption.length > 1024)
      return NextResponse.json({ message: 'Selecciona un archivo y usa hasta 1024 caracteres.' }, { status: 400 })
    file = attachment
    body = caption
  } else {
    const parsed = await parseJson(request, ReplyBody)
    if ('error' in parsed) return parsed.error
    body = parsed.data.body
  }

  try {
    const result = await sendOutboundReply({
      conversation_id: id,
      body,
      ...(file && { file }),
      sent_by_id: auth.user.id,
      actor_role: auth.user.role,
    })
    return NextResponse.json({ data: result.message }, { status: 201 })
  } catch (err) {
    if (err instanceof MediaValidationError) return NextResponse.json({ message: err.message }, { status: 400 })
    if (err instanceof WhatsappOutboundError) {
      return NextResponse.json(
        { code: err.code, error: err.code, message: err.message },
        { status: err.status },
      )
    }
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

