import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission } from '@/lib/auth'
import { parseJson } from '@/lib/validate'
import {
  canAccessConversation,
  canWriteConversation,
  findConversationOrThrow,
} from '@/services/conversations'
import {
  createConversationNote,
  listConversationNotes,
  NoteError,
} from '@/services/conversation-notes'

type Params = { params: Promise<{ id: string }> }

const NoteBody = z.object({
  body: z.string().trim().min(1).max(2000),
})

/**
 * GET /api/conversations/:id/notes — the internal notes of a conversation.
 *
 * Reading a conversation is not enough: the notes belong to THAT chat, so the
 * caller must be the holder or have privileged access. Admin
 * and Supervisor read any chat; an agent reads only the ones they own.
 */
export async function GET(request: Request, ctx: Params) {
  const auth = await requirePermission(['conversation.read'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  try {
    const conversation = await findConversationOrThrow(id)
    if (!canWriteConversation(auth.user, conversation)) {
      return NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: 'No tienes acceso a esta conversación',
        },
        { status: 403 },
      )
    }

    const data = await listConversationNotes(id)
    return NextResponse.json({ data })
  } catch (err) {
    if (err instanceof NoteError) {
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

/**
 * POST /api/conversations/:id/notes — write ONE internal note.
 *
 * Writing a note is writing to the conversation, so it follows the same rule
 * as answering: the holder writes, and a chat without a holder has to be
 * taken first. A note NEVER reaches WhatsApp: it is stored in `notes`, never
 * in `messages`.
 */
export async function POST(request: Request, ctx: Params) {
  const auth = await requirePermission(['conversation.assign'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  const parsed = await parseJson(request, NoteBody)
  if ('error' in parsed) return parsed.error

  try {
    const conversation = await findConversationOrThrow(id)
    if (!canAccessConversation(auth.user, conversation)) {
      return NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: 'No tienes acceso a esta conversación',
        },
        { status: 403 },
      )
    }
    if (!canWriteConversation(auth.user, conversation)) {
      if (conversation.assigned_agent_id === null) {
        return NextResponse.json(
          {
            code: 'conversation_unassigned',
            error: 'conversation_unassigned',
            message: 'La conversación no tiene titular: tómala antes de responder',
          },
          { status: 409 },
        )
      }
      return NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: 'Esta conversación cambió de titular',
        },
        { status: 403 },
      )
    }

    if (conversation.status === 'closed') {
      return NextResponse.json({ code: 'conversation_finalized', message: 'Esta atención ya finalizó' }, { status: 409 })
    }
    const note = await createConversationNote(id, parsed.data.body, auth.user.id)
    return NextResponse.json({ data: note }, { status: 201 })
  } catch (err) {
    if (err instanceof NoteError) {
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
