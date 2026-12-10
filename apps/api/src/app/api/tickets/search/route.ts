import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/auth'
import { getQuery } from '@/lib/validate'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

import { buildTicketSummary, TICKET_SUMMARY_SELECT, unwrapRelated, type TicketSummaryJoin } from '@/services/ticket-summaries'

type Contact = { email: string | null; name: string | null; country: string | null }

export async function GET(request: Request) {
  const auth = await requirePermission(['ticket.read'], request)
  if ('error' in auth) return auth.error

  const q = getQuery<{ q?: string; limit?: number }>(request, {
    q: (v) => v,
    limit: (v) => Math.min(50, Math.max(1, parseInt(v, 10) || 25)),
  })

  const query = q.q?.trim() ?? ''
  const limit = q.limit ?? 25
  if (!query) return NextResponse.json({ data: [] })

  const admin = createSupabaseAdminClient()
  const pattern = `%${query}%`

  // 1) Find contact ids matching email/name/country.
  const { data: contacts, error: cErr } = await admin
    .from('contacts')
    .select('id')
    .or(`email.ilike.${pattern},name.ilike.${pattern},country.ilike.${pattern}`)
    .limit(limit)
  if (cErr) throw cErr
  const contactIds = ((contacts ?? []) as { id: string }[]).map((c) => c.id)

  // 2) Find tickets by name OR by one of those contact ids, join contact.
  const ors = [`name.ilike.${pattern}`]
  if (contactIds.length > 0) {
    ors.push(`contact_id.in.(${contactIds.join(',')})`)
  }
  const { data: tickets, error: tErr } = await admin
    .from('tickets')
    .select(`${TICKET_SUMMARY_SELECT}, contact:contacts(email, name, country)`)
    .or(ors.join(','))
    .order('updated_at', { ascending: false })
    .limit(limit)
  if (tErr) throw tErr

  const rows = (tickets ?? []) as unknown as Array<TicketSummaryJoin & { contact: Contact | Contact[] | null }>
  const data = rows.map(({ contact, ...row }) => {
    const c = unwrapRelated(contact)
    return {
      ...buildTicketSummary(row),
      contact_email: c?.email ?? null,
      contact_name: c?.name ?? null,
      contact_country: c?.country ?? null,
    }
  })
  return NextResponse.json({ data })
}
