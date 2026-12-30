import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission, requireAllPermissions } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { parseJson, getQuery } from '@/lib/validate'
import {
  listConversations,
  isPrivileged,
  canAccessConversation,
  findOrCreateConversationForContact,
  ConversationError,
} from '@/services/conversations'

const ListQuery = z.object({
  contact_id: z.string().uuid().optional(),
  assigned_agent_id: z.string().uuid().optional(),
  status: z.enum(['open', 'pending', 'closed']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  /** Soporte only: restrict to conversations they already took. */
  mine: z.coerce.boolean().optional(),
})

const CreateBody = z.object({
  contact_id: z.string().uuid(),
})

export async function GET(request: Request) {
  const auth = await requirePermission(['conversation.read'], request)
  if ('error' in auth) return auth.error

  const parsed = ListQuery.safeParse(getQuery(request, {
    limit: (v) => Number(v),
  }))
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: 'validation_failed',
        error: 'validation_failed',
        message: 'Invalid query params',
        details: parsed.error.issues,
      },
      { status: 400 },
    )
  }

  const filter = parsed.data
  try {
    // W2: Non-privileged staff only see the conversations they own, plus the unassigned
    // queue so they can claim one. `mine=true` narrows to their own only.
    const scope =
      !isPrivileged(auth.user)
        ? { ...filter, assigned_agent_id: auth.user.id, include_unassigned: !filter.mine && filter.status !== 'closed' }
        : filter

    const data = await listConversations(scope)
    return NextResponse.json({ data })
  } catch (err) {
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
 * Open or reuse the active WhatsApp thread for a registered person. It
 * stays unassigned until claimed; the reply path enforces the service window.
 */
export async function POST(request: Request) {
  const auth = await requireAllPermissions(['conversation.assign', 'contact.read'], request)
  if ('error' in auth) return auth.error

  const parsed = await parseJson(request, CreateBody)
  if ('error' in parsed) return parsed.error

  try {
    const { data: contact, error } = await createSupabaseAdminClient().from('contacts')
      .select('id').eq('id', parsed.data.contact_id).is('deleted_at', null).maybeSingle()
    if (error) throw error
    if (!contact) return NextResponse.json({ message: 'Cliente no disponible.' }, { status: 404 })
    const conversation = await findOrCreateConversationForContact(parsed.data.contact_id)
    if (!canAccessConversation(auth.user, conversation))
      return NextResponse.json({ code: 'assignment_changed', message: 'Esta conversación ya pertenece a otro agente.' }, { status: 409 })
    return NextResponse.json({ data: conversation }, { status: 201 })
  } catch (err) {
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
