import { NextResponse } from 'next/server'
import { requireAllPermissions } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { isPrivileged } from '@/services/conversations'

export async function GET(request: Request) {
  const auth = await requireAllPermissions(['conversation.read', 'conversation.assign'], request)
  if ('error' in auth) return auth.error
  const raw = new URL(request.url).searchParams.get('q')?.trim().slice(0, 100) ?? ''
  // Query grammar cannot be supplied by the browser; permit names and phones, not PostgREST operators.
  const term = raw.replace(/[^\p{L}\p{N}\s+.-]/gu, '').replace(/\./g, '').trim()
  if (raw && term.length < 2) return NextResponse.json({ data: [] })
  let query = createSupabaseAdminClient().from('conversations')
    .select('id, contact_id, assigned_agent_id, status, contact:contacts!inner(id, whatsapp_number, name)')
    .neq('status', 'closed').not('assigned_agent_id', 'is', null).is('contact.deleted_at', null)
    .order('last_message_at', { ascending: false, nullsFirst: false }).limit(50)
  if (!isPrivileged(auth.user)) query = query.eq('assigned_agent_id', auth.user.id)
  if (term) {
    const digits = term.replace(/\D/g, '')
    query = query.or(`name.ilike.%${term}%,whatsapp_number.ilike.%${digits.length >= 2 ? digits : term}%`, { referencedTable: 'contact' })
  }
  const { data, error } = await query
  if (error) return NextResponse.json({ message: 'No se pudieron buscar destinatarios.' }, { status: 500 })
  return NextResponse.json({ data: data ?? [] })
}
