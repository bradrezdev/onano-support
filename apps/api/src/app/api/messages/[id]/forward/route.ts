import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAllPermissions } from '@/lib/auth'
import { parseJson } from '@/lib/validate'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { canReadConversationHistory } from '@/services/conversation-history'
import { assertCanWriteToConversation, ConversationError, type Conversation } from '@/services/conversations'
import { readChatFile, MediaValidationError } from '@/services/chat-media'
import { sendOutboundReply, WhatsappOutboundError } from '@/services/whatsapp-outbound'

const ForwardBody = z.strictObject({ destination_id: z.string().uuid(), media_index: z.number().int().min(0).max(99).optional() })

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAllPermissions(['conversation.read', 'conversation.assign'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params
  const parsed = await parseJson(request, ForwardBody)
  if ('error' in parsed) return parsed.error
  const destination = parsed.data.destination_id
  try {
    const { data, error } = await createSupabaseAdminClient().from('messages')
      .select('body, media_urls, conversation_id, conversation:conversations!inner(contact_id,status,assigned_agent_id)')
      .eq('id', id).maybeSingle<{ body: string | null; media_urls: unknown; conversation_id: string; conversation: Pick<Conversation,'contact_id'|'status'|'assigned_agent_id'> }>()
    if (error) throw error
    if (!data || !(await canReadConversationHistory(auth.user, data.conversation)))
      return NextResponse.json({ message: 'Mensaje no disponible.' }, { status: 404 })
    if (data.conversation_id === destination)
      return NextResponse.json({ message: 'Selecciona otra conversación.' }, { status: 400 })
    await assertCanWriteToConversation({ conversation_id: destination, actor_id: auth.user.id, actor_role: auth.user.role })
    let file: File | undefined
    let body = data.body ?? ''
    if (parsed.data.media_index !== undefined) {
      const ref = Array.isArray(data.media_urls) && data.media_urls[parsed.data.media_index]
      if (typeof ref !== 'string') return NextResponse.json({ message: 'Adjunto no disponible.' }, { status: 404 })
      const attachment = await readChatFile(ref)
      if (!attachment?.body) return NextResponse.json({ message: 'Adjunto no disponible.' }, { status: 404 })
      // Cap before allocating the full file. Only the existing validated upload formats may be sent.
      const reader = attachment.body.getReader()
      const chunks: Uint8Array[] = []
      let size = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > 4000000) throw new MediaValidationError('El máximo por archivo es 4 MB.')
          chunks.push(new Uint8Array(value))
        }
      } finally { await reader.cancel().catch(() => undefined) }
      const type = attachment.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
      file = new File(chunks, type === 'application/pdf' ? 'adjunto.pdf' : 'adjunto', { type })
      // Forward the chosen media itself. Captions are forwarded separately as text.
      body = ''
    }
    if ((!file && !body.trim()) || body.length > 4096) return NextResponse.json({ message: 'El mensaje no contiene texto reenviable.' }, { status: 400 })
    const result = await sendOutboundReply({ conversation_id: destination, body, sent_by_id: auth.user.id, actor_role: auth.user.role, ...(file && { file }) })
    return NextResponse.json({ data: result.message }, { status: 201 })
  } catch (err) {
    if (err instanceof MediaValidationError) return NextResponse.json({ message: err.message }, { status: 400 })
    if (err instanceof WhatsappOutboundError || err instanceof ConversationError)
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status })
    return NextResponse.json({ message: 'No se pudo reenviar el mensaje.' }, { status: 500 })
  }
}
