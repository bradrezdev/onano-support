import { beforeEach, describe, expect, it, vi } from 'vitest'

const { permission, rpc, from } = vi.hoisted(() => ({ permission: vi.fn(), rpc: vi.fn(), from: vi.fn() }))

vi.mock('@/lib/auth', () => ({ requirePermission: permission }))
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => ({ rpc, from }) }))

const { GET } = await import('./route')

const actorId = 'aaaaaaa1-0000-4000-8000-000000000000'
const contactQuery = {
  select: vi.fn(), filter: vi.fn(), order: vi.fn(), limit: vi.fn(), or: vi.fn(),
  then: (resolve: (value: unknown) => void) => { resolve({ data: [{ id: 'customer-thread' }], error: null }) },
}
const firstCursorDate = '2026-01-01T12:00:00.123456+00:00'

function search(q: string, cursor?: string) {
  const url = new URL('https://crm.test/api/conversations/search')
  url.searchParams.set('q', q)
  if (cursor !== undefined) url.searchParams.set('cursor', cursor)
  return GET(new Request(url))
}

beforeEach(() => {
  vi.resetAllMocks()
  permission.mockResolvedValue({ user: { id: actorId, role: 'admin', role_key: 'custom_role' } })
  rpc.mockResolvedValue({ data: [], error: null })
  from.mockReturnValue(contactQuery)
  contactQuery.select.mockReturnThis()
  contactQuery.filter.mockReturnThis()
  contactQuery.order.mockReturnThis()
  contactQuery.limit.mockReturnThis()
  contactQuery.or.mockReturnThis()
})

describe('GET /api/conversations/search', () => {
  it('requires conversation.read before using the service role', async () => {
    permission.mockResolvedValue({ error: new Response(null, { status: 403 }) })
    expect((await search('hola')).status).toBe(403)
    expect(permission).toHaveBeenCalledWith(['conversation.read'], expect.any(Request))
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects short, oversized, or invalid input before querying', async () => {
    expect((await search(' ')).status).toBe(400)
    expect((await search('q'.repeat(121))).status).toBe(400)
    expect((await search('ab\0')).status).toBe(400)
    for (const cursor of ['', 'garbage', Buffer.from(JSON.stringify(['ayer', actorId])).toString('base64url')]) {
      expect((await search('hola', cursor)).status).toBe(400)
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('takes actor and privilege from the session, preserving the literal query', async () => {
    const response = await search('  100%_\\  ')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(rpc).toHaveBeenCalledWith('search_conversation_messages', {
      p_actor: actorId, p_privileged: false, p_query: '100%_\\',
      p_before_at: null, p_before_id: null, p_limit: 26,
    })
    permission.mockResolvedValue({ user: { id: actorId, role: 'soporte', role_key: 'supervisor' } })
    await search('hola')
    expect(rpc).toHaveBeenLastCalledWith('search_conversation_messages', expect.objectContaining({ p_privileged: true }))
  })

  it('matches contact names literally in readable conversations on the first page', async () => {
    const response = await search('Alejandra (MX).*')
    expect((await response.json()).data.conversations).toEqual([{ id: 'customer-thread' }])
    expect(from).toHaveBeenCalledWith('conversations')
    expect(contactQuery.select).toHaveBeenCalledWith(expect.stringContaining('contacts!inner'))
    expect(contactQuery.filter).toHaveBeenCalledWith('contact.name', 'imatch', 'Alejandra \\(MX\\)\\.\\*')
    expect(contactQuery.or).toHaveBeenCalledWith(`assigned_agent_id.eq.${actorId},and(assigned_agent_id.is.null,status.neq.closed)`)
    expect(contactQuery.limit).toHaveBeenCalledWith(20)
  })

  it('paginates by timestamp and message id, preserving microseconds', async () => {
    const rows = Array.from({ length: 26 }, (_, i) => ({
      id: `aaaaaaa1-0000-4000-8000-${String(i).padStart(12, '0')}`,
      created_at: firstCursorDate,
    }))
    rpc.mockResolvedValueOnce({ data: rows, error: null })
    const first = await (await search('hola')).json()
    expect(first.data.items).toEqual(rows.slice(0, 25))
    expect(first.data.next_cursor).toBeTruthy()
    const next = await (await search('hola', first.data.next_cursor)).json()
    expect(next.data).toEqual({ items: [], next_cursor: null })
    expect(rpc).toHaveBeenLastCalledWith('search_conversation_messages', expect.objectContaining({
      p_before_at: firstCursorDate,
      p_before_id: rows[24].id,
    }))
  })

  it('does not return database details to the client', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'internal details' } })
    const response = await search('hola')
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('internal details')
  })
})
